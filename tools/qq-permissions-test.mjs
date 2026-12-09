import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { profileStore } from '../lib/whale-profile.mjs'
import { activityStore, activityRunner } from '../lib/social-activity.mjs'
import { whaleChat } from '../lib/whale-chat.mjs'
import { qqGroupChat } from '../lib/qq-group-chat.mjs'
import { whaleLife } from '../lib/whale-life.mjs'
import { callTool, completion, fixtureReply } from './chat-model-fixture.mjs'
import { qqGrant } from '../lib/qq-permissions.mjs'
import { settingsHandler } from '../lib/whale-connections.mjs'

function fixture(t, options = {}) {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-04T12:00:00+08:00')})
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-qq-acl-'))
  const profile = profileStore(dir), activity = activityStore(dir)
  const actor = { appId: '42', group: 'group1', member: 'leader' }
  const item = { id: 'BV1234567890', title: '纸飞机', description: '公开榜单', url: 'https://www.bilibili.com/video/BV1234567890/' }
  let at = Date.now() + 1000, seq = 0
  const now = () => at
  const sent = [], prompts = [], feeds = []
  const deps = { profile, activity, now, resolveKey: async () => 'test', account: async () => ({ binding: 'test-bot' }),
    life:{watchGroup:async(_,id)=>({bvid:id,title:item.title,summary:'只取到公开简介',coverage:{}})},
    browse: async id => { feeds.push(id); return [item] },
    request: async (_, init) => { const payload = JSON.parse(init.body); prompts.push(payload); return completion(fixtureReply(payload)) }, ...options }
  const adapter = { respond: qqGroupChat(deps), send: async (e, text, canSend) => { if (canSend()) sent.push({ e, text }) } }
  const runner = activityRunner({ profile, store: activity, browse: deps.browse, adapters: {}, now })
  const admin = whaleChat(deps)
  function grant(member, role, identity = actor) {
    return profile.update({ ...identity, action: 'qqGrant', member, role, revision: profile.read().revision })
  }
  function say(member, text, identity = {}, id) {
    at += 5500
    return runner.reply({ ...actor, member, channel: 'qq', scope: 'incoming', binding: 'test-bot', id: id || 'm' + ++seq, at, text, ...identity }, adapter)
  }
  profile.update({ action: 'activity', channel: 'qq', enabled: true, revision: 0 })
  t.after(() => { runner.stop(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { dir, profile, activity, actor, item, admin, grant, say, sent, prompts, feeds, now }
}

test('every verified member can converse without enrollment; actor, group and channel switches still apply', async t => {
  const { profile, activity, actor, grant, say, sent, prompts } = fixture(t)
  await say('guest', '你好', { nickname: '小明' })
  await say('guest', '再聊聊')
  assert.equal(prompts.length, 2)
  assert.equal(prompts[0].tools, undefined)
  assert.match(JSON.parse(prompts[0].messages[1].content).公开人设.markdown,/本鲸鱼/)
  assert.ok(prompts[1].messages.some(row => row.role === 'assistant' && row.content === '你好呀'))
  assert.equal(profile.read().qqGrants.length, 0)
  assert.equal(activity.qqRegistrations(actor)[0].member, 'guest')
  grant('guest', 'none')
  const count = activity.snapshot().replies.length
  await say('guest', '还能听见吗')
  assert.equal(sent.length, 2)
  assert.equal(activity.snapshot().replies.length, count)
  await say('guest', '你好', { group: 'group2' })
  await say('guest', '你好', { appId: '99' })
  assert.equal(sent.length, 4)
  grant('guest', 'chat')
  await say('guest', '你好')
  assert.equal(sent.length, 5)
  profile.update({ action: 'activity', channel: 'qq', enabled: false, revision: profile.read().revision })
  await say('fresh', '你好')
  assert.equal(sent.length, 5)
})

test('only the owner can browse either platform or access this group’s diary', async t => {
  const { actor, activity, item, grant, say, prompts, sent, feeds, now } = fixture(t)
  grant('leader', 'owner')
  activity.remember('tieba', { ...item, title: 'DSH 私人记录' }, now())
  activity.rememberGroup({ ...actor, group: 'other' }, 'bili', { ...item, title: '别群记录' }, now())
  for (const [phrase, platform] of [['刷 B 站', 'bili'], ['去逛贴吧', 'tieba']]) {
    const before = feeds.length
    await say('guest', phrase)
    await say('leader', phrase, { group: 'other' })
    assert.equal(feeds.length, before)
    await say('leader', phrase)
    assert.equal(feeds.at(-1), platform)
    assert.equal(feeds.length, before + 1)
  }
  await say('guest', '今天逛了什么')
  assert.match(sent.at(-1).text, /主人权限/)
  await say('leader', '今天逛了什么')
  assert.match(sent.at(-1).text, /纸飞机/)
  assert.doesNotMatch(sent.at(-1).text, /DSH 私人记录|别群记录/)
  await say('leader', '一起聊聊')
  assert.deepEqual(prompts.at(-1).tools.map(tool => tool.function.name), ['browse_game_chart','choose_video','discuss_video','search_topic', 'browse_feed', 'today_readings'])
  assert.doesNotMatch(JSON.stringify(prompts.at(-1)), /DSH 私人记录|别群记录|当前设置/)
})

test('settings alone change QQ permissions; old group and private management commands only direct users to settings', async t => {
  const { profile, activity, actor, admin, say, sent } = fixture(t)
  const handler = settingsHandler({ store: profile, accounts: { snapshot: () => ({}) }, activity, readBody: req => req.body })
  async function call(body) {
    let code, data
    await handler({ method: body ? 'POST' : 'GET', body: JSON.stringify(body) }, { writeHead(status) { code = status }, end(raw) { data = JSON.parse(raw) } })
    return { code, data }
  }
  const set = role => call({ action: 'qqGrant', revision: profile.read().revision, ...actor, role })
  assert.equal((await set('browse')).code, 400)
  assert.equal((await set('owner')).code, 200)
  const before = profile.read()
  const info = (await call({ action: 'qqAccessInfo' })).data
  assert.equal(info.defaultRole, 'chat')
  assert.deepEqual(Object.keys(info.roles).sort(), ['chat', 'none', 'owner'])
  assert.equal(info.grants[0].role, 'owner')
  assert.doesNotMatch(JSON.stringify((await call()).data), /leader|qqGrants/)
  for (const text of ['授权 guest 主人', '撤销 leader', '查看权限', '暂停全部自动回复', '把名字改成圆鲸']) {
    await say('leader', text)
    assert.match(sent.at(-1).text, /设置/)
  }
  assert.equal((await admin({ message: 'QQ群 42 group1 授权 guest 主人' })).settingsPage, 'QQ 群权限')
  assert.deepEqual(profile.read(), before)
  assert.equal((await set('chat')).code, 200)
  await say('leader', '刷 B 站')
  assert.match(sent.at(-1).text, /主人权限/)
})

test('legacy readers lose the browse tool and privileged history on upgrade, while owners retain it', async t => {
  const { dir, profile, actor, say, sent, feeds, prompts } = fixture(t)
  const member = (id, role) => ({ ...actor, member: id, token: 'old-' + id, since: 1, role })
  const db = new DatabaseSync(path.join(dir, 'whale-social.sqlite'))
  try {
    db.prepare('UPDATE profile SET data=? WHERE id=1').run(JSON.stringify({ ...profile.read(),
      qqGrants: [member('reader', 'browse'), member('leader', 'owner')] }))
  } finally { db.close() }
  assert.equal(qqGrant(profile.read(), { ...actor, member: 'reader' }).role, 'chat')
  assert.notEqual(qqGrant(profile.read(), { ...actor, member: 'reader' }).token, 'old-reader')
  await say('reader', '刷 B 站')
  assert.match(sent.at(-1).text, /主人权限/)
  await say('reader', '你好')
  assert.equal(prompts.at(-1).tools, undefined)
  assert.equal(feeds.length, 0)
  await say('leader', '去逛贴吧')
  assert.deepEqual(feeds, ['tieba'])
})

test('untrusted model output cannot give members browse tools or the owner settings tools', async t => {
  let name = 'browse_feed'
  const { grant, say, sent, feeds, profile } = fixture(t, { request: async () => Response.json({ choices: [{ message: {
    tool_calls: [{ function: { name, arguments: '{"platform":"bili"}' } }] } }] }) })
  await say('guest', '换一条看看')
  assert.equal(feeds.length, 0)
  assert.match(sent.at(-1).text, /当前权限不支持/)
  grant('leader', 'owner')
  await say('leader', '换一条看看')
  assert.deepEqual(feeds, ['bili'])
  const revision = profile.read().revision
  name = 'suggest_setting'
  await say('leader', '帮我管一下')
  assert.match(sent.at(-1).text, /当前权限不支持/)
  assert.equal(profile.read().revision, revision)
})

test('demoting an owner during a browse prevents recording and sending, even if immediately re-promoted', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  const { actor, say, grant, activity, item, sent } = fixture(t, { browse: async () => { started.resolve(); return finish.promise } })
  grant('leader', 'owner')
  const pending = say('leader', '刷 B 站')
  await started.promise
  grant('leader', 'chat')
  grant('leader', 'owner')
  finish.resolve([item])
  await assert.rejects(pending, /变更/)
  assert.equal(activity.groupFinds(actor).length, 0)
  assert.equal(sent.length, 0)
})

test('only the owner can search a topic; follow-ups use this member’s history and record only a selected video', async t => {
  let searches = 0
  const { actor, activity, grant, say, sent } = fixture(t, { request: async (url, init) => {
    const payload = JSON.parse(init.body)
    if (url.endsWith('/v1/tools/search')) {
      searches++
      assert.equal(payload.query, '比特币 暴跌 site:www.bilibili.com')
      return Response.json({ results: [{ title: 'BTC 抛售分析', snippet: '视频讨论跌幅', url: 'https://www.bilibili.com/video/BV1234567890/', rerank_score: 2 }] })
    }
    if (payload.messages[0].content.startsWith('你正在和对方聊天。')) return completion(fixtureReply(payload))
    if (payload.response_format) return completion({ content: '{"indices":[0]}' })
    if (payload.messages.at(-1).content === '聊聊比特币暴跌') return completion({ content: '想去 B 站看看大家怎么说吗？' })
    if (payload.tools) assert.equal(payload.messages.at(-2).content, '想去 B 站看看大家怎么说吗？')
    return completion(callTool('search_topic', { platform: 'bili', query: '比特币 暴跌' }))
  } })
  await say('guest', '好，去找讨论')
  assert.equal(searches, 0)
  grant('leader', 'owner')
  await say('leader', '聊聊比特币暴跌')
  await say('leader', '好，去找讨论')
  assert.equal(searches, 1)
  assert.match(sent.at(-1).text, /bilibili.com\/video\/BV1234567890/)
  assert.deepEqual(activity.groupFinds(actor).map(row => row.id), ['BV1234567890'])
  assert.equal(activity.snapshot().finds.length, 0)
})

test('group follow-ups reuse public evidence; revocation while composing prevents sending or recording a reference',async t=>{
  const gate=Promise.withResolvers(), started=Promise.withResolvers()
  const ids=['BV1234567890','BV1234567891'], gathers=[]
  let reader,wait=false
  const f=fixture(t,{
    browse:async()=>ids.map(id=>({id,title:'公开游戏 '+id,description:'候选简介',url:'https://www.bilibili.com/video/'+id+'/'})),
    life:{watchGroup:(...args)=>reader.watchGroup(...args)},
    request:async(_,init)=>{
      const p=JSON.parse(init.body)
      if (p.tools) {
        const current=JSON.parse(p.messages[1].content).当前视频
        if (p.messages.at(-1).content==='哪里有意思') {
          assert.equal(current.id,ids[0])
          return completion(callTool('discuss_video'))
        }
        return completion(callTool('choose_video',{query:''}))
      }
      const rows=JSON.parse(p.messages[1].content)['本次工具材料']
      assert.equal(rows[0].level,'读过视频片段')
      assert.doesNotMatch(JSON.stringify(p),/私人游戏笔记/)
      if (wait) {started.resolve();await gate.promise}
      return completion({content:JSON.stringify({text:'倒计时结束前接球那一下真巧。',cited:[0]})})
    },
  })
  reader=whaleLife({profile:f.profile,activity:f.activity,resolveKey:async()=>'fixture',
    publicVideo:{gather:async id=>{
      gathers.push(id)
      return {evidence:{title:'公开游戏 '+id,aid:'5',subtitles:[{s:12,text:'接球'}],comments:[],frames:[],hotspots:[],missing:[]},images:[]}
    }},
    request:async(_,init)=>{
      assert.doesNotMatch(init.body,/私人游戏笔记/)
      return completion({content:JSON.stringify({summary:'接球时刚好到点',diary:'刚好接上',reflection:'时间配合得好',topic:'',marks:[]})})
    }})
  f.activity.life.save({bvid:ids[0],title:'私人游戏笔记',marks:[]},'2026-12-04',f.now())
  f.grant('leader','owner')
  await f.say('leader','看个游戏视频')
  await f.say('leader','哪里有意思')
  assert.deepEqual(gathers,[ids[0]])
  assert.equal(f.sent.length,2)
  assert.match(f.sent[1].text,/倒计时结束前接球/)
  assert.equal(f.activity.groupReport(f.actor,ids[0]).marks.length,0)
  assert.equal(f.activity.groupReport({...f.actor,group:'elsewhere'},ids[0]),undefined)
  assert.equal(f.activity.life.report(ids[0]).title,'私人游戏笔记')
  wait=true
  const pending=f.say('leader','换一个')
  await started.promise
  f.grant('leader','chat')
  gate.resolve()
  await assert.rejects(pending,/变更/)
  assert.equal(f.sent.length,2)
  assert.deepEqual(f.activity.groupDiscussions(f.sent[0].e).map(row=>row.id),[ids[0]])
  assert.equal(f.activity.life.report(ids[1]),undefined)
})
