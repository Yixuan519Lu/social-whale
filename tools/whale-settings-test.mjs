import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { profileStore } from '../lib/whale-profile.mjs'
import { personaLimit, setTonePreference, tonePreference } from '../lib/whale-persona.mjs'
import { socialHandler } from '../lib/social.mjs'
import { connections, settingsHandler } from '../lib/whale-connections.mjs'
import { activityStore } from '../lib/social-activity.mjs'

function createStore(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-04T12:00:00+08:00')})
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-profile-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return { store: profileStore(dir), dir }
}
async function call(handler, url, method, body) {
  let status, data
  await handler({ url, method, body: JSON.stringify(body) }, {
    writeHead(value) { status = value }, end(value) { data = JSON.parse(value) },
  })
  return { status, data }
}
const readBody = req => req.body

test('new replies require saved draft permission, retained switches resume only for new notifications',async t=>{
  const {store}=createStore(t)
  const handler=settingsHandler({store,readBody})
  const save=body=>call(handler,'/','POST',{...body,revision:store.read().revision})
  for (const platform of ['bili','tieba']) {
    const drafts=value=>save({action:'platform',platform,interests:'',drafts:value})
    const replies=enabled=>save({action:'activity',channel:platform,enabled})
    await drafts(false)
    assert.equal((await replies(true)).status,400)
    assert.equal(store.read().activity[platform],0)
    await drafts(true)
    const start=(await replies(true)).data.profile.activity[platform]
    await drafts(false)
    t.mock.timers.tick(1000)
    assert.equal((await drafts(true)).data.profile.activity[platform],start+1000)
    await drafts(false)
    assert.equal((await replies(false)).status,200)
    assert.equal((await drafts(true)).data.profile.activity[platform],0)
  }
})

test('legacy profiles inherit the shipped Markdown and retain edits across old clients, conflicts and restarts', t => {
  const { store, dir } = createStore(t)
  const template = fs.readFileSync(new URL('../SOUL.md',import.meta.url),'utf8').replace(/\r\n/g,'\n').trim()
  assert.equal(store.read().persona.markdown, template)
  assert.match(template, /## 称呼与语气[\s\S]+## 性格与日常[\s\S]+## 浏览与分享[\s\S]+## 工作原则/)
  const old = store.update({action:'persona',revision:0,name:'我的鲸鱼',voice:'保留原来的语气'})
  old.signatureStyle = ''
  old.persona = {name:'我的鲸鱼',voice:'保留原来的语气'}
  const db = new DatabaseSync(path.join(dir,'whale-social.sqlite'))
  try { db.prepare('UPDATE profile SET data=? WHERE id=1').run(JSON.stringify(old)) } finally { db.close() }
  const migrated = store.read().persona
  assert.equal(migrated.name,old.persona.name)
  assert.equal(tonePreference(migrated.markdown),old.persona.voice)
  assert.equal(setTonePreference(migrated.markdown,''), template)
  assert.equal(migrated.voice,undefined)
  assert.match(store.read().signatureStyle,/普通话/)
  const data = {action:'personaDocument',revision:old.revision,...old.persona,markdown:'# 自己的鲸鱼\n\n先观察星图。'}
  const edited = store.update(data)
  assert.throws(()=>store.update({...data, markdown:'过期'}, 'qq'),{status:403})
  assert.throws(()=>store.update({...data, markdown:'过期'}),{status:409})
  assert.throws(()=>store.update({...data, revision:edited.revision, markdown:'字'.repeat(personaLimit+1)}),{status:400})
  store.update({action:'persona',revision:edited.revision,name:'新昵称',voice:''})
  assert.deepEqual(profileStore(dir).read().persona,{name:'新昵称',markdown:data.markdown})
})

test('existing schedules keep their former number of slots and older settings clients retain the new limit',t=>{
  const {dir,store}=createStore(t)
  const update=change=>store.update({...change,revision:store.read().revision})
  const saved=update({action:'persona',name:'鲸鱼'})
  saved.routine.windows='08:00-10:00,12:00-14:00,18:00-20:00'
  delete saved.routine.dailyVideos
  const db=new DatabaseSync(path.join(dir,'whale-social.sqlite'))
  try {db.prepare('UPDATE profile SET data=? WHERE id=1').run(JSON.stringify(saved))} finally {db.close()}
  assert.equal(profileStore(dir).read().routine.dailyVideos,3)
  update({action:'routine',...saved.routine,dailyVideos:0})
  assert.equal(update({action:'routine',...saved.routine}).routine.dailyVideos,0)
})

test('legacy tone joins full or custom documents once and later edits share the same section', t => {
  const {store,dir} = createStore(t)
  const legacy = store.update({action:'persona',revision:0,name:'圆鲸'})
  const markdown = '~~~md\n## 称呼与语气\n~~~\n## 观察\n'.padEnd(3000,'鲸')
  const voice = '先核实。\n## 这是语气里的文字\n'+'长'.repeat(460)
  legacy.persona = {name:'圆鲸',markdown,voice}
  const db = new DatabaseSync(path.join(dir,'whale-social.sqlite'))
  try { db.prepare('UPDATE profile SET data=? WHERE id=1').run(JSON.stringify(legacy)) } finally {db.close()}
  const joined = store.read().persona.markdown
  assert.ok(joined.startsWith(markdown))
  assert.equal(tonePreference(joined),voice)
  assert.equal(joined,store.read().persona.markdown)
  const changed = store.update({action:'personaDocument',revision:legacy.revision,name:'阿鲸',markdown:joined.replace('先核实。','先核对。')})
  assert.equal(changed.persona.name,'阿鲸')
  assert.equal(changed.persona.voice,undefined)
  assert.throws(()=>store.update({action:'personaDocument',revision:changed.revision,name:'别名',markdown:' '}),{status:400})
  assert.deepEqual(store.read().persona,changed.persona)
  const renamed = store.update({action:'persona',revision:changed.revision,name:'小蓝'})
  assert.equal(renamed.persona.markdown,changed.persona.markdown)
  const short = store.update({action:'persona',revision:renamed.revision,voice:'说短句。'})
  assert.equal(tonePreference(short.persona.markdown),'说短句。')
  assert.ok(short.persona.markdown.startsWith(markdown))
  assert.ok(!short.persona.markdown.includes('先核对。'))
  assert.deepEqual(profileStore(dir).read().persona,short.persona)
  const moved = '## 称呼与语气\n\n~~~\n> 表达偏好：这是示例\n~~~\n\n自己写的称呼。\n\n> 表达偏好：简短\n\n## 日常\n常看星星。'
  assert.equal(setTonePreference(moved,'温和'),moved.replace('简短','温和'))
})

test('persistent settings, scoped rules, conflicts and revocation', t => {
  const { store, dir } = createStore(t)
  assert.equal(store.read().revision, 0)
  const first = store.update({ action: 'persona', revision: 0, name: '阿鲸', voice: '简短俏皮' })
  assert.equal(profileStore(dir).read().persona.name, '阿鲸')
  assert.throws(() => store.update({ action: 'persona', revision: 0, name: '旧', voice: '旧' }), { status: 409 })
  const edit = { action: 'remember', platform: 'bili', rule: '先谈细节', source: '纸飞机' }
  const memory = store.update(edit)
  assert.equal(store.update(edit).revision, memory.revision)
  assert.equal(memory.memories[0].source, '纸飞机')
  const after = store.update({ action: 'forget', revision: memory.revision, id: memory.memories[0].id })
  assert.deepEqual(after.memories, [])
  assert.ok(after.revision > first.revision)
  assert.throws(() => store.update({ ...edit, platform: '__proto__' }), { status: 400 })
})

test('persona, style and read history stay out of summaries; public drafts are scoped', async t => {
  const { store } = createStore(t)
  store.update({ action: 'remember', platform: 'tieba', rule: '贴吧偏好', source: '一个帖子' })
  const r = store.update({ action: 'remember', platform: 'bili', rule: 'B站偏好', source: '一个视频' })
  store.update({ action: 'platform', platform: 'bili', drafts: true, interests: '纸飞机', revision: r.revision })
  const prompts = []
  const handler = socialHandler({ profile: store, resolveKey: async () => 'test', readBody, request: async (url, options) => {
    if (url.includes('deepseek.com')) {
      prompts.push(JSON.parse(options.body).messages)
      return Response.json({ choices: [{ message: { content: '测试结果' } }] })
    }
    return Response.json({ code: 0, data: { item: ['上期教程','纸飞机'].map((title, i) => ({
      bvid: 'BV123456789' + i, title, owner: { name: '老师' },
    })) } })
  } })
  const run = (method, body) => call(handler, '/?platform=bili', method, body)
  assert.equal((await run('GET')).data.items[0].title, '纸飞机')
  await run('POST', { id: 'BV1234567890' })
  assert.doesNotMatch(JSON.stringify(prompts.at(-1)), /偏好/)
  assert.equal(store.recent()[0].title, '上期教程')
  assert.equal(store.recent()[0].summary, '测试结果')
  assert.match(store.recent()[0].url, /BV1234567890/)
  await run('POST', { id: 'BV1234567890', action: 'read' })
  assert.equal(store.recent()[0].summary, '测试结果')
  await run('POST', { id: 'BV1234567891', action: 'opinion' })
  assert.match(prompts.at(-1)[1].content, /上期教程/)
  await run('POST', { id: 'BV1234567891', action: 'draft' })
  assert.match(prompts.at(-1)[0].content, /铁盆盛白米饭/)
  assert.match(prompts.at(-1)[0].content, /B站偏好/)
  assert.doesNotMatch(JSON.stringify(prompts.at(-1)), /贴吧偏好|上期教程/)
  await run('POST', { id: 'BV1234567891', action: 'suggest', before: '这个真好呀', after: '这个动作收尾很干净' })
  assert.equal(store.read().memories.length, 2)
  store.update({ action: 'platform', platform: 'bili', drafts: false, interests: '', revision: store.read().revision })
  assert.equal((await run('POST', { id: 'BV1234567891', action: 'draft' })).status, 403)
})

test('account verification, binding, billing link and unlink never expose credential values', async t => {
  const { store } = createStore(t)
  const vault = new Map()
  const accounts = connections({
    async resolve(name) { return { value: vault.get(name) } },
    async set(name, value) { vault.set(name, value) }, async unset(name) { vault.delete(name) },
  }, async () => 'model-secret', async (url, opts) => {
    assert.equal(opts.redirect, 'error')
    if (url.startsWith('https://tieba.baidu.com/')) return Response.json({ is_login: Number(opts.headers.Cookie === 'BDUSS=t-secret') })
    assert.equal(url, 'https://api.bilibili.com/x/web-interface/nav')
    return Response.json({ code: 0, data: { isLogin: opts.headers.Cookie === 'SESSDATA=b-secret', mid: 42, uname: '鱼' } })
  },store)
  const handler = settingsHandler({ store, accounts, readBody })
  const run = (method, body) => call(handler, '/', method, body)
  assert.equal((await run('POST', { action: 'bind', platform: 'tieba', value: 'bad' })).status, 422)
  assert.equal(vault.size, 0)
  for (const [platform, value] of [['bili','b-secret'],['tieba','t-secret']]) {
    assert.equal((await run('POST', { action: 'bind', platform, value })).status, 200)
    assert.equal((await run('POST', { action: 'verify', platform })).status, 200)
    const snapshot = (await run('GET')).data
    assert.equal(snapshot.connections.platforms[platform].configured, true)
    assert.equal(snapshot.connections.model.billingUrl, 'https://platform.deepseek.com/top_up')
    assert.doesNotMatch(JSON.stringify(snapshot), /model-secret|t-secret|b-secret/)
    assert.equal((await run('POST', { action: 'unlink', platform })).status, 200)
    assert.equal(vault.size, 0)
  }
})

test('account status survives reopening and restarting, tracks credential rotation, outage, expiry and unlink',async t=>{
  const {dir}=createStore(t)
  const vault=new Map([['DSHW_BILI_SESSDATA','legacy-session']])
  const credentials={resolve:async k=>({value:vault.get(k)}),set:async(k,v)=>vault.set(k,v),unset:async k=>vault.delete(k)}
  let checks=0,payload={code:0,data:{isLogin:true,mid:42,uname:'蓝鲸测试号'}}
  function start() {
    const store=profileStore(dir)
    const accounts=connections(credentials,async()=>'',async(_url,opts)=>{
      ++checks
      return Response.json(opts.headers.Cookie==='SESSDATA=wrong-account'?{code:-101}:payload)
    },store)
    const handler=settingsHandler({store,accounts,readBody})
    return (action,value)=>call(handler,'/?view=settings',action?'POST':'GET',action && {action,platform:'bili',value})
  }
  let run=start()
  assert.equal((await run()).data.connections.platforms.bili.configured,true)
  assert.equal(checks,0)
  const pair=await Promise.all([run('accountStatus'),run('accountStatus')])
  const good=pair[0].data.verification
  assert.deepEqual(good,{status:'verified',identity:{uid:'42',nickname:'蓝鲸测试号'},verifiedAt:Date.now()})
  assert.deepEqual(pair[1],pair[0])
  assert.equal(checks,1)
  run=start()
  assert.deepEqual((await run('accountStatus')).data.verification,good)
  assert.equal(checks,1)
  assert.doesNotMatch(JSON.stringify((await run()).data.connections),/蓝鲸测试号|legacy-session/)
  assert.equal((await run('bind','wrong-account')).status,422)
  assert.deepEqual((await run('accountStatus')).data.verification,good)
  payload={code:-412}
  assert.equal((await run('verify')).status,502)
  const missed=(await run('accountStatus')).data.verification
  assert.equal(checks,3)
  assert.deepEqual(missed,{...good,status:'unavailable',checkedAt:Date.now()})
  t.mock.timers.tick(5*60000)
  payload={code:-101}
  const expired=(await run('accountStatus')).data.verification
  assert.deepEqual(expired,{status:'invalid',checkedAt:Date.now()})
  assert.equal(checks,4)
  vault.set('DSHW_BILI_SESSDATA','rotated-session')
  payload={code:0,data:{isLogin:true,mid:123,uname:'新账号'}}
  assert.equal((await run('accountStatus')).data.verification.identity.uid,'123')
  assert.equal(checks,5)
  assert.equal((await run('verify')).status,200)
  assert.equal(checks,6)
  const db=new DatabaseSync(path.join(dir,'whale-social.sqlite'))
  try {
    const rows=()=>db.prepare('SELECT * FROM account_verification').all()
    assert.equal(rows().length,1)
    assert.doesNotMatch(JSON.stringify(rows()),/legacy-session|rotated-session|蓝鲸测试号/)
    assert.equal((await run('unlink')).status,200)
    assert.deepEqual((await start()('accountStatus')).data,{configured:false})
    assert.equal(rows().length,0)
  } finally { db.close() }
})

test('saved settings inputs and credential indicators round trip through a fresh host instance',async t=>{
  const {dir}=createStore(t)
  const vault=new Map()
  const credentials={resolve:async k=>({value:vault.get(k)}),set:async(k,v)=>vault.set(k,v),unset:async k=>vault.delete(k)}
  function start() {
    const store=profileStore(dir),activity=activityStore(dir)
    const handler=settingsHandler({store,activity,accounts:connections(credentials,async()=>'',fetch,store),readBody})
    return {activity,run:(body)=>call(handler,'/?view=settings',body?'POST':'GET',body)}
  }
  const first=start()
  const persona={name:'小圆',markdown:'## 观察\n\n先听潮声。'}
  const routine={windows:'10:00-12:00',dailyVideos:5,vision:true,share:false,channel:'at',owner:'1234567890123456789'}
  const scope={appId:'42',group:'group-a',member:'member-b',role:'owner'}
  let revision=0
  for (const change of [{action:'personaDocument',...persona},{action:'signatureStyle',value:'短一点'},
    {action:'chatSleep',sleep:'22:30-07:45'},{action:'routine',...routine},
    ...['roam','bili','tieba','qq'].map(channel=>({action:'activity',channel,enabled:true})),
    ...['bili','tieba'].map(platform=>({action:'platform',platform,interests:platform+' 观星',drafts:false})),
    {action:'qqGrant',...scope}]) {
    const result=await first.run({...change,revision})
    assert.equal(result.status,200,JSON.stringify(result.data.error))
    revision=result.data.profile.revision
  }
  assert.equal((await first.run({action:'editSignature',expected:'',value:'本鲸在观星。'})).status,200)
  const secrets={DSHW_BILI_CSRF:'a'.repeat(32),DSHW_QQ_APP_ID:'923456789',DSHW_QQ_APP_SECRET:'fixture-secret-value'}
  for (const [field,value] of Object.entries(secrets)) assert.equal((await first.run({action:'chatCredential',field,value})).data.configured,true)
  first.activity.close()
  const next=start()
  try {
    const {data}=await next.run()
    assert.equal(data.signature,'本鲸在观星。')
    assert.equal(data.profile.signatureStyle,'短一点')
    assert.deepEqual(data.profile.persona,{...persona,voice:''})
    assert.deepEqual(data.profile.routine,{...routine,sleep:'22:30-07:45'})
    for (const platform of ['bili','tieba']) assert.deepEqual(data.profile.platforms[platform],{interests:platform+' 观星',drafts:false})
    assert.ok(Object.values(data.profile.activity).every(Boolean))
    assert.deepEqual((await next.run({action:'qqAccessInfo'})).data.grants,[scope])
    assert.deepEqual((await next.run({action:'qqAppId'})).data,{appId:secrets.DSHW_QQ_APP_ID})
    for (const [field,value] of Object.entries(secrets)) {
      assert.equal(vault.get(field),value)
      assert.equal(data.connections.chat[field].configured,true)
      assert.ok(!JSON.stringify(data).includes(value))
      assert.equal((await next.run({action:'chatCredential',field,value:null})).data.configured,false)
    }
    assert.equal(vault.size,0)
  } finally { next.activity.close() }
})
