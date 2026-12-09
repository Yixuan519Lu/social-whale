import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { activityStore } from '../lib/social-activity.mjs'
import { profileStore } from '../lib/whale-profile.mjs'
import { feedReader } from '../lib/social.mjs'
import { readingJournal } from '../lib/reading-journal.mjs'
import { readingInterests } from '../lib/reading-interests.mjs'
import { contextLimits, conversationMessages, estimateTokens } from '../lib/chat-context.mjs'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-discovery-'))
  const activity = activityStore(dir), profile = profileStore(dir)
  t.after(() => { activity.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { dir, activity, profile }
}

test('private turns survive restart, page backwards, isolate browsers and deduplicate retries', async t => {
  const { activity } = fixture(t)
  const thread = 'a'.repeat(64)
  let calls = 0, context
  const turn = async ({ message, history }) => {
    calls++
    context = history
    return message === 'BDUSS=private' ? { text: '请前往设置', omitFromHistory: true } : { text: '答' + message }
  }
  const send = (n, message = String(n)) => activity.privateTurn({ thread, requestId: n.toString(16).padStart(32, '0'), message }, turn)
  for (let i = 1; i <= 39; i++) await send(i)
  await send(40, 'BDUSS=private')
  activity.close()
  await send(39)
  assert.equal(calls, 40)
  await send(41)
  assert.equal(context.length, 64)
  assert.equal(context.at(-1).content, '答39')
  const page = await activity.privateTurn({ thread, action: 'history' }, turn)
  assert.equal(page.turns.length, 30)
  assert.equal(page.more, true)
  assert.equal(page.turns.at(-2).question, '账号与连接')
  assert.doesNotMatch(JSON.stringify(page), /BDUSS=private/)
  const older = await activity.privateTurn({ thread, action: 'history', before: page.turns[0].id }, turn)
  assert.equal(older.turns.length, 11)
  assert.equal(older.turns[0].question, '1')
  assert.equal((await activity.privateTurn({ thread: 'b'.repeat(64), action: 'history' }, turn)).turns.length, 0)
  const gate = Promise.withResolvers()
  const pending = activity.privateTurn({ thread, requestId: 'f'.repeat(32), message: '等待' }, () => gate.promise)
  assert.equal((await activity.privateTurn({ thread, action: 'history' }, turn)).pending, true)
  await assert.rejects(send(42), { status: 409 })
  gate.resolve({ text: '完成' })
  await pending
})

test('the daily journal combines manual reads, discoveries, notes and delivery receipts by platform and ID', t => {
  const {activity,profile,dir} = fixture(t)
  const day = '2026-12-04', start = Date.parse(day+'T00:00:00+08:00')
  const id = 'BV1234567890'
  const video = {id,title:'纸飞机',url:'https://www.bilibili.com/video/'+id+'/',description:'飞行'}
  profile.recordRead('bili',video,{summary:'手动摘要',opinion:'翅尖有意思'})
  const db = new DatabaseSync(path.join(dir,'whale-social.sqlite'))
  try {db.prepare('UPDATE reading SET at=?').run(start)} finally {db.close()}
  activity.remember('bili',video,start+1)
  const slot=day+'/0', token=activity.life.claim(slot,start+2,start+2)
  activity.life.save({bvid:id,aid:'123',title:video.title,diary:'看懂了折法',marks:[{kind:'字幕'}],score:5,share:'有趣的实验'},
    day,start+3,{slot,token,routine:{share:true,channel:'dm',owner:''},shareRevision:0})
  activity.remember('tieba',{...video,id:'yesterday'},start-1)
  activity.remember('tieba',{...video,id:'tomorrow'},start+86400000)
  for (let i=0;i<32;i++) activity.remember('tieba',{...video,id:String(i)},start+4+i)
  activity.rememberGroup({appId:'42',group:'test'},'tieba',{...video,title:'群内内容'},start)
  const first=readingJournal(profile,activity,day)
  assert.equal(first.items.length,30)
  assert.equal(first.hasMore,true)
  const last=readingJournal(profile,activity,day,{focus:id})
  assert.equal(last.page,1)
  assert.equal(last.hasMore,false)
  const all=[...first.items,...last.items]
  assert.equal(all.length,33)
  const [row]=all.filter(r=>r.id===id)
  assert.equal(row.summary,'手动摘要')
  assert.equal(row.opinion,'翅尖有意思')
  assert.equal(row.video.diary,'看懂了折法')
  assert.equal(row.share.delivery,'widget')
  assert.equal(row.share.status,'已收入挂件')
  assert.doesNotMatch(JSON.stringify(all),/群内内容|yesterday|tomorrow/)
  assert.equal(readingJournal(profile,activity,'2026-12-03').items[0].id,'yesterday')
})

test('model budgets keep the most recent complete turns before older pairs and reading extracts', () => {
  for (const scope of ['private', 'qq']) {
    const limits = contextLimits[scope]
    const tools = [{ type: 'function', description: '搜'.repeat(1200) }]
    const history = Array.from({ length: 40 }, (_, i) => [
      { role: 'user', content: i + '问' + '鲸'.repeat(1100) }, { role: 'assistant', content: i + '答' + '鱼'.repeat(1800) },
    ]).flat()
    history.splice(-4, 0, { role: 'user', content: 'SESSDATA=private' }, { role: 'assistant', content: '凭据回复' })
    const lastTwo = history.slice(-4)
    const messages = conversationMessages({ scope, tools, system: 'sys', current: '去贴吧找找讨论', history, metadata: {},
      materialName: '摘录', materials: Array.from({ length: 40 }, () => '材'.repeat(450)) })
    assert.deepEqual(messages.slice(-5, -1), lastTwo)
    assert.equal(messages.at(-1).content, '去贴吧找找讨论')
    const pairs = messages.slice(2, -1)
    assert.equal(pairs.length % 2, 0)
    assert.ok(pairs.length < limits.turns * 2)
    assert.doesNotMatch(JSON.stringify(messages), /private|凭据回复/)
    assert.ok(estimateTokens([messages, tools]) + limits.output <= limits.window)
    assert.ok(estimateTokens(JSON.parse(messages[1].content).摘录) <= limits.material)
  }
})

test('older SQLite tables upgrade in place and keep more than forty readings and past signatures', t => {
  const { activity, profile, dir } = fixture(t)
  const old = new DatabaseSync(path.join(dir, 'whale-activity.sqlite'))
  old.exec("CREATE TABLE finds(platform TEXT,id TEXT,title TEXT,description TEXT,url TEXT,at INTEGER,PRIMARY KEY(platform,id)); INSERT INTO finds VALUES('tieba','0','旧帖子','','',1)")
  old.close()
  const social = new DatabaseSync(path.join(dir, 'whale-social.sqlite'))
  social.exec("CREATE TABLE reading(platform TEXT,id TEXT,title TEXT,author TEXT,at INTEGER,PRIMARY KEY(platform,id)); INSERT INTO reading VALUES('bili','0','旧阅读','',1)")
  social.close()
  const group = { appId: '42', group: 'test' }
  for (let n = 1; n <= 55; n++) {
    const item = { id: String(n), title: '摄影', description: '镜头', topic: '摄影', url: '', author: '' }
    profile.recordRead('bili', item)
    activity.remember('tieba', item, n)
    activity.rememberGroup(group, 'tieba', item, n)
  }
  assert.equal(profile.recent().at(-1).title, '旧阅读')
  assert.equal(activity.recentFinds('tieba').find(r => r.id === '0').title, '旧帖子')
  assert.equal(activity.groupFinds(group).length, 55)
  for (const day of ['2026-12-01', '2026-12-02']) {
    activity.claimSignature(day)
    activity.saveSignature(day, '签名' + day)
  }
  const db = new DatabaseSync(path.join(dir, 'whale-activity.sqlite'), { readOnly: true })
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM signature_history').get().n, 2) } finally { db.close() }
})

test('only reviewed interests steer personal feeds; exploration and QQ histories stay independent', async t => {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-04T12:00:00+08:00')})
  const { profile, activity } = fixture(t)
  let now = Date.now()
  const video = { bvid: 'BV1234567890', title: '天文望远镜', desc: '星空' }
  const other = { bvid: 'BV1234567891', title: '钢琴音乐' }
  const similar = { bvid: 'BV1234567892', title: '天文摄影与望远镜' }
  const urls = []
  let roll=0.5
  const browse = feedReader(async url => {
    urls.push(new URL(url))
    if (url.includes('baidu.com')) return Response.json({ data: { forum: { name: new URL(url).searchParams.get('kw') }, thread_list: [{ tid: 42, title: '镜头对比' }] } })
    if (url.includes('/archive/related')) return Response.json({ code: 0, data: [video] })
    return Response.json({ code: 0, data: { item: [other, video, similar] } })
  }, { activity, profile, now: () => now, random:()=>roll })
  const first = await browse('bili')
  assert.equal(first[0].id, other.bvid)
  profile.recordRead('bili', first[1])
  assert.equal((await browse('bili'))[0].id,other.bvid)
  assert.deepEqual(browse.learned('bili'),[])
  const tag={topic:'天文',reason:'想再用星图辨认星座。'}
  const rows=[video,{...video,bvid:'BV1234567893'}].map(v=>({source:'video',id:v.bvid,title:v.title,forum:'',at:now,version:'fixture',auto:true}))
  activity.interests.commit(rows,rows.map(()=>[tag]),()=>rows,now)
  assert.equal((await browse('bili'))[0].id, similar.bvid)
  assert.equal(urls.length, 1)
  now += 61000
  await browse('bili')
  assert.ok(rows.some(r=>r.id===urls.at(-1).searchParams.get('bvid')))
  roll=0.19
  const exploratory=await browse.forRoam('bili')
  assert.equal(exploratory.explore,true)
  assert.deepEqual(exploratory.items.map(i=>i.id),[other.bvid])
  assert.match(urls.at(-1).pathname, /feed\/rcmd/)
  roll=0.20
  const group = { appId: '42', group: 'one' }
  await browse('bili', group)
  assert.match(urls.at(-1).pathname, /feed\/rcmd/)
  activity.rememberGroup(group, 'bili', first[0], now)
  now += 61000
  await browse('bili', group)
  assert.equal(urls.at(-1).searchParams.get('bvid'), other.bvid)
  profile.recordRead('tieba', { id: '28', topic: '摄影', title: '摄影镜头入门' })
  await browse('tieba')
  assert.notEqual(urls.at(-1).searchParams.get('kw'), '摄影')
  const old = { platform: 'bili', id: 'old', title: '吉他', at: now - 91 * 86400000 }
  assert.deepEqual(readingInterests('bili', '', [old], [], now).learned, [])
})
