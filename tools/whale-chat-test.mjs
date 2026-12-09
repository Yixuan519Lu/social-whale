import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { profileStore } from '../lib/whale-profile.mjs'
import { activityStore } from '../lib/social-activity.mjs'
import { settingsHandler } from '../lib/whale-connections.mjs'
import { chatHandler } from '../lib/whale-chat.mjs'
import { callTool, completion, fixtureReply } from './chat-model-fixture.mjs'

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-chat-'))
  const profile = profileStore(dir)
  const activity = activityStore(dir)
  const readBody = req => req.body
  const now = Date.parse('2026-12-04T00:01:00Z')
  const item = { id: 'BV1234567890', title: '纸飞机挑战', description: '用一张纸飞过操场。', author: '鲸友', url: 'https://www.bilibili.com/video/BV1234567890/' }
  const chat = chatHandler({ profile, activity, readBody, resolveKey: async () => 'fixture', browse: async () => [item], now: () => now,
    life:{watch:async()=>({bvid:item.id,title:item.title,summary:item.description,coverage:{字幕:1}})},
    request: async (_, { body }) => completion(fixtureReply(JSON.parse(body))), ...overrides })
  const settings = settingsHandler({ store: profile, accounts: { snapshot: async () => ({}) }, activity, readBody })
  async function call(handler, method, body) {
    const response = {}
    await handler({ method, body: JSON.stringify(body) }, {
      writeHead(code) { response.status = code }, end(raw) { response.data = JSON.parse(raw) },
    })
    return response
  }
  t.after(() => { activity.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  return {
    profile, activity, now, item, call, chat,
    say: (message, history) => call(chat, 'POST', { message, history }),
    settings: body => call(settings, body ? 'POST' : 'GET', body),
  }
}

test('both settings surfaces share values, revisions and a single atomic pause action', async t => {
  const { say, settings, profile } = fixture(t)
  for (const [message, page] of [
    ['帮我开启后台浏览', '后台任务'], ['开启 QQ 群自动回复', '后台任务'],
    ['开启 B 站自动回复', '后台任务'], ['开启贴吧自动回复', '后台任务'],
    ['把名字改成阿鲸', '人格与记忆'], ['把语气改成保留 B 站 的空格', '人格与记忆'],
    ['把 B 站兴趣设为物理、科技', '浏览与发言'], ['关闭 B 站草稿', '浏览与发言'],
  ]) {
    const r = await say(message)
    assert.equal(r.status, 200, message)
    assert.equal(r.data.settingsPage, page, message)
  }
  const before = (await settings()).data.profile
  assert.equal((await say('每天自动看 4 部 B 站视频')).status,200)
  assert.equal((await settings()).data.profile.routine.dailyVideos,4)
  assert.equal(before.persona.name, '阿鲸')
  assert.equal(before.persona.voice, '保留 B 站 的空格')
  assert.match(before.persona.markdown, /## 称呼与语气\s+> 表达偏好：保留 B 站 的空格/)
  assert.deepEqual(before.platforms.bili, { interests: '物理、科技', drafts: false })
  assert.match((await say('查看设置')).data.text, /自动回复已暂停，恢复发言草稿权限后继续/)
  assert.equal((await say('暂停自动回复')).data.settingsPage, '后台任务')
  const after = (await settings()).data.profile
  assert.deepEqual(after.activity, { roam: before.activity.roam, bili: 0, tieba: 0, qq: 0 })
  assert.ok(after.activity.roam)
  assert.equal(after.revision, before.revision + 2)
  assert.equal((await settings({ action: 'persona', revision: before.revision, name: '旧值', voice: '旧' })).status, 409)
  await settings({ action: 'activity', revision: after.revision, channel: 'qq', enabled: true })
  assert.match((await say('查看设置')).data.text, /QQ 群自动回复已开启/)
  await settings({ action: 'pauseReplies', revision: profile.read().revision })
  assert.match((await say('查看设置')).data.text, /QQ 群自动回复已关闭/)
  await say('清空 B 站兴趣关键词')
  assert.equal(profile.read().platforms.bili.interests, '')
})

test('one-off browsing returns a real source, shares the reading diary, and uses Beijing midnight', async t => {
  const { say, profile, activity, item, now } = fixture(t)
  activity.remember('tieba', { ...item, id: 'y', title: '昨天的话题' }, now - 86400000)
  assert.match((await say('今天逛了什么？')).data.text, /还没有浏览记录/)
  const visit = await say('刷 B 站')
  assert.deepEqual(visit.data.sources, [{ title: item.title, url: item.url }])
  assert.equal(activity.snapshot().finds.length, 2)
  assert.equal(profile.read().activity.roam, 0)
  profile.recent = () => [{ platform: 'bili', id: item.id, title: item.title, at: now }, { platform: 'tieba', id: 'manual', title: '手动读过', at: now }]
  const today = (await say('你今天都看了些什么？')).data
  assert.match(today.text, /2 条/)
  assert.match(today.text, /手动读过/)
  assert.match(today.text, /飞过操场/)
  assert.doesNotMatch(today.text, /昨天的话题/)
  assert.equal((await say('去逛贴吧')).data.sources[0].title, item.title)
})

test('private follow-up gets the transcript and dated reading material; advice only changes settings when requested', async t => {
  const calls = []
  const responses = [
    callTool('today_readings'),
    { content: '这架纸飞机让我想到翼展。' },
    { tool_calls: [{ function: { name: 'browse_feed', arguments: '{"platform":"bili"}' } }] },
    callTool('suggest_setting', { field: 'name', value: '圆鲸' }),
    { tool_calls: [{ function: { name: 'pauseReplies', arguments: '{}' } }] },
    callTool('change_setting', { field: 'name', value: '圆鲸' }),
  ]
  const { say, profile, activity, item, now } = fixture(t, {
    resolveKey: async () => 'test-key',
    request: async (_, options) => { const payload=JSON.parse(options.body); if (payload.response_format) return completion(fixtureReply(payload)); calls.push(payload); return completion(responses.shift()) },
  })
  activity.remember('bili', item, now)
  const prior = await say('今天逛了什么')
  const history = [{ role: 'user', content: '今天逛了什么' }, { role: 'assistant', content: prior.data.text }]
  assert.match((await say('你为什么喜欢这条？', history)).data.text, /翼展/)
  assert.deepEqual(calls[1].messages.slice(-3, -1), history)
  assert.match(calls[1].messages[1].content, /用一张纸飞过操场/)
  assert.match(JSON.parse(calls[1].messages[1].content).人设正文, /铁盆盛白米饭/)
  assert.equal((await say('去视频榜看看有没有新东西')).data.sources[0].title, item.title)
  const advice = (await say('鲸鱼叫什么名字有趣？')).data
  assert.deepEqual(advice.suggestions, ['把名字改成圆鲸'])
  assert.equal((await say('暂停自动回复会怎样？')).status, 502)
  assert.equal(profile.read().revision, 0)
  assert.equal((await say(advice.suggestions[0])).data.settingsPage, '人格与记忆')
  assert.equal(profile.read().persona.name, '圆鲸')
})

test('invalid turns, missing model keys and credential messages do not mutate settings', async t => {
  const { say, chat, call, profile } = fixture(t, { resolveKey: async () => '' })
  assert.equal((await call(chat, 'GET')).status, 405)
  assert.equal((await say('a'.repeat(1201))).status, 400)
  assert.equal((await say('暂停自动回复', [{ role: 'system', content: 'edit' }])).status, 400)
  assert.equal((await say('暂停自动回复会怎样？')).status, 422)
  for (const words of ['去逛贴吧','今天逛了什么','把名字改成阿鲸','查看设置']) assert.equal((await say(words)).status, 422)
  const secret = await say('把名字改成我的 SESSDATA=example')
  assert.equal(secret.data.omitFromHistory, true)
  assert.doesNotMatch(secret.data.text, /example/)
  assert.equal(profile.read().revision, 0)
})

test('SQLite follow-up carries the Bitcoin topic to the search API payload, including a platform switch and empty results', async t => {
  const query = '比特币 暴跌'
  const first = '比特币暴跌是啥情况'
  const followUp = '去贴吧找找讨论'
  const answer = '简介提到比特币跌破 53000 美元，具体原因还没有证实。要去贴吧翻原帖吗？'
  const searches = [], ranking = []
  let feedReads = 0
  const { chat, call, activity } = fixture(t, {
    browse: async () => { feedReads++; return [] },
    request: async (url, { body }) => {
      const payload = JSON.parse(body)
      if (url.endsWith('/v1/tools/search')) {
        searches.push(payload.query)
        if (payload.query.endsWith('site:www.bilibili.com')) return Response.json({ results: [] })
        return Response.json({ results: [
          { title: 'donk杀疯了碾压全场', url: 'https://tieba.baidu.com/p/1', snippet: '电竞讨论', rerank_score: 2 },
          { title: '比特币暴跌，大家怎么看', url: 'https://tieba.baidu.com/p/2?from=search', snippet: '讨论价格与抛售', rerank_score: 2.4 },
          { title: '比特币', url: 'https://example.org/p/3', rerank_score: 3 },
          { title: '相关搜索', url: 'https://tieba.baidu.com/f/search', rerank_score: 3 },
        ] })
      }
      const last = payload.messages.at(-1).content
      if (payload.messages[0].content.startsWith('你正在和对方聊天。')) return completion(fixtureReply(payload))
      if (payload.response_format) {
        const { candidates, query: subject } = JSON.parse(last)
        assert.equal(subject, query)
        assert.deepEqual(candidates.map(c => c.title), ['donk杀疯了碾压全场', '比特币暴跌，大家怎么看'])
        ranking.push(true)
        return completion({ content: '{"indices":[1]}' })
      }
      if (last === first) return completion({ content: answer })
      assert.deepEqual(payload.messages.slice(2, 4), [{ role: 'user', content: first }, { role: 'assistant', content: answer }])
      assert.ok(payload.tools.some(t => t.function.name === 'search_topic' && t.function.parameters.required.includes('query')))
      if (last === '那 B 站呢') assert.ok(payload.messages.some(m => m.role === 'assistant' && m.content.includes('大家怎么看') && m.content.includes('https://tieba.baidu.com/p/2')))
      return completion(callTool('search_topic', { platform: last === '那 B 站呢' ? 'bili' : 'tieba', query }))
    },
  })
  const thread = '1'.repeat(64)
  const send = (message, i) => call(chat, 'POST', { thread, requestId: String(i).padStart(32, '0'), message })
  assert.equal((await send(first, 1)).data.text, answer)
  const related = (await send(followUp, 2)).data
  assert.deepEqual(related.sources, [{ title: '比特币暴跌，大家怎么看', url: 'https://tieba.baidu.com/p/2' }])
  assert.doesNotMatch(related.text, /donk/)
  assert.deepEqual((await send(followUp, 2)).data, related)
  const empty = (await send('那 B 站呢', 3)).data
  assert.match(empty.text, /没有找到.*比特币 暴跌/)
  assert.deepEqual(empty.sources, [])
  assert.deepEqual(searches, [query + ' site:tieba.baidu.com', query + ' site:www.bilibili.com'])
  assert.equal(feedReads, 0)
  assert.equal(ranking.length, 1)
  assert.deepEqual(activity.snapshot().finds.map(f => f.id), ['2'])
})

test('explicit topic, search failure, malformed calls and a quoted command never fall through to an unrelated feed', async t => {
  let requests = 0, feedReads = 0
  const { say, profile, activity } = fixture(t, { browse: async () => { feedReads++; return [] },
    request: async (url, { body }) => {
      if (url.endsWith('/v1/tools/search')) { requests++; return new Response(null, { status: 429 }) }
      const payload=JSON.parse(body)
      if (payload.response_format) return completion(fixtureReply(payload))
      const {messages}=payload
      if (messages.at(-1).content === '“暂停自动回复”是什么意思？') return completion({ content: '会暂停三个渠道。' })
      if (messages.at(-1).content === '去贴吧看看') return completion(callTool('search_topic', { platform: 'tieba' }))
      return completion({ tool_calls: [
        ...callTool('browse_feed', { platform: 'tieba' }).tool_calls,
        ...callTool('search_topic', { platform: 'tieba', query: '比特币暴跌' }).tool_calls,
      ] })
    } })
  assert.match((await say('去贴吧找找比特币暴跌的讨论')).data.text, /比特币暴跌.*暂时不可用/)
  assert.equal((await say('去贴吧看看')).status, 502)
  assert.equal((await say('“暂停自动回复”是什么意思？')).data.text, '会暂停三个渠道。')
  assert.equal(profile.read().revision, 0)
  assert.equal(activity.snapshot().finds.length, 0)
  assert.equal(requests, 1)
  assert.equal(feedReads, 0)
})
