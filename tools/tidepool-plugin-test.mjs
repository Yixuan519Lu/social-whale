import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activityRunner, activityStore } from '../lib/social-activity.mjs'
import { profileStore } from '../lib/whale-profile.mjs'
import { settingsHandler } from '../lib/whale-connections.mjs'
import { whaleChat } from '../lib/whale-chat.mjs'
import { qqGroupChat } from '../lib/qq-group-chat.mjs'
import tidepool from '../lib/plugins/tidepool.mjs'
import { defineSea, sea } from '../lib/sea-world.mjs'
import { qqGrant } from '../lib/qq-permissions.mjs'
import { callTool, completion } from './chat-model-fixture.mjs'

function fixture(t) {
  const dir=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'whale-shells-'))
  const profile=profileStore(dir.path), activity=activityStore(dir.path)
  t.after(()=>{activity.close();dir.remove()})
  const clock={at:Date.parse('2026-12-05T12:00:00+08:00')}
  const prompts=[]
  const deps={profile,activity,now:()=>clock.at,resolveKey:async()=>'fixture',account:async()=>({binding:'robot'}),
    request:async(url,opts)=>{
      assert.equal(url,'https://api.deepseek.com/chat/completions')
      const prompt=JSON.parse(opts.body)
      prompts.push(prompt)
      if (prompt.response_format) {
        const row=JSON.parse(prompt.messages[1].content)['本次工具材料'][0]
        const text=row.scene?'我捡到了一枚'+row.scene.subject+'！浪花挠了挠我的尾巴。':row.summary
        return completion({content:JSON.stringify({text,cited:[]})})
      }
      const input=prompt.messages.at(-1).content
      return completion(callTool('tidepool_pick',{input}))
    }}
  const update=change=>profile.update({...change,revision:profile.read().revision})
  const toggle=enabled=>update({action:'plugin',id:'tidepool',enabled})
  const option=(key,value)=>update({action:'pluginOption',id:'tidepool',key,value})
  async function play(input,overrides={},offer) {
    if (input.startsWith('出售') && offer===undefined) {
      const market=(overrides.activity ?? activity).readRound('tidepool','market')
      const view=tidepool.commands[0].snapshot(null,{shore:'东岸'},market?.book,market?.book?.day).inventory
      const item=view.items.find(s=>s.sell===input)
      offer={price:item.price,revision:item.quote?.revision ?? 0}
    }
    const handler=settingsHandler({...deps,...overrides,store:profile,readBody:async()=>JSON.stringify({action:'playPlugin',command:'tidepool_pick',marketDay:'2026-12-05',input,offer})})
    const result={writeHead(code){this.code=code},end(raw){this.body=JSON.parse(raw)}}
    await handler({method:'POST'},result)
    return result
  }
  return {dir,profile,activity,clock,prompts,deps,update,toggle,option,play}
}

test('new islands extend the world and must point to a registered activity and sprite',()=>{
  const distant={...sea.byId.get('west'),id:'outer-reef',x:sea.width+250,y:sea.height+300}
  const larger=defineSea([...sea.places,distant])
  assert.ok(larger.width>sea.width && larger.height>sea.height)
  assert.equal(larger.byId.get('outer-reef').activity,'shore')
  for (const invalid of [{id:'shop'},{activity:'unknown'},{art:'missing'},{x:-2}]) {
    assert.throws(()=>defineSea([...sea.places,{...distant,...invalid}]),/无效的海域地点/)
  }
})

test('arrival is scoped to the waking pet, persists coordinates and does not pick or open the market',async t=>{
  const {toggle,clock,profile,activity,deps,prompts}=fixture(t)
  const post=async body=>{
    const api=settingsHandler({...deps,store:profile,readBody:async()=>JSON.stringify({command:'tidepool_pick',...body})})
    const res={writeHead(code){this.code=code},end(raw){this.body=JSON.parse(raw)}}
    await api({method:'POST'},res)
    return res
  }
  toggle(true)
  const old={inventory:{east_fan:2},coins:8,shore:'西岸',recent:[],daily:{day:'2026-12-05',count:7}}
  activity.updateRound('tidepool','private',()=>({state:old}))
  const east=sea.byId.get('east')
  const landing=await post({action:'pluginArrive',target:{x:east.x,y:east.y}})
  assert.equal(landing.body.companion.name,profile.read().persona.name)
  assert.equal(landing.body.inventory.position.place,'east')
  assert.equal(landing.body.inventory.shore,'东岸')
  assert.equal(landing.body.inventory.remaining,3)
  assert.equal(landing.body.inventory.coins,8)
  assert.equal(landing.body.inventory.total,2)
  assert.equal((await post({action:'pluginArrive',target:{x:-3,y:3}})).code,400)
  const water={x:616,y:590}
  await post({action:'pluginArrive',target:water})
  assert.equal((await post({action:'playPlugin',mapPlace:'east',input:'蓝色'})).code,409)
  assert.equal(activity.readRound('tidepool','market'),null)
  assert.deepEqual((await post({action:'pluginHistory'})).body.inventory.position,water)
  clock.at=Date.parse('2026-12-05T23:45:00+08:00')
  assert.equal((await post({action:'pluginArrive',target:east})).code,409)
  assert.deepEqual(activity.readRound('tidepool','private').position,water)
  assert.equal(prompts.length,0)
  assert.ok(!tidepool.commands.some(c=>c.name==='tidepool_watch'))
})
test('inventory starts at zero, accumulates, switches shore and sells atomically',async t=>{
  const {activity,dir,play,toggle,deps}=fixture(t)
  toggle(true)
  activity.updateRound('tidepool','private',()=>({state:{recent:[{title:'旧图鉴'}]}}))
  activity.collection('tidepool','private').add('east_fan')
  const first=(await play('查看背包')).body
  assert.equal(first.inventory.total,0)
  assert.equal(first.inventory.coins,0)
  assert.deepEqual(first.recent,[])
  await Promise.all([play('蓝色'),play('蓝色')])
  await play('去西岸')
  await play('白色')
  const price=first.inventory.items.find(i=>i.name==='云帽螺').price
  const sales=await Promise.all([play('出售云帽螺'),play('出售云帽螺')])
  assert.equal(sales.filter(r=>r.body.text.includes('卖出')).length,1)
  const saved=(await play('查看背包')).body
  assert.equal(saved.inventory.total,2)
  assert.equal(saved.inventory.coins,price)
  assert.equal(saved.inventory.shore,'西岸')
  assert.equal(saved.recent.length,3)
  assert.ok((await whaleChat(deps)({message:'查看背包'})).text.includes('2 枚贝壳，'+price+' 枚金币'))
  activity.close()
  const reopened=activityStore(dir.path)
  try {assert.equal(reopened.readRound('tidepool','private').coins,price)} finally {reopened.close()}
})

test('the journal carries forward legacy catches and attaches late narration to the correct catch',async t=>{
  const {toggle,activity,play}=fixture(t)
  toggle(true)
  const old={at:Date.parse('2026-12-04T12:00:00+08:00'),title:'米粒螺',detail:'东岸 · 白色 · 拾到 1 枚'}
  activity.updateRound('tidepool','private',()=>({state:{inventory:{},coins:0,recent:[old]}}))
  const cmd=tidepool.commands[0]
  assert.deepEqual((await play('查看背包')).body.inventory.journal,[old])
  const first=(await play('白色',{resolveKey:async()=>''})).body.inventory.journal[0]
  const second=(await play('白色')).body.inventory.journal[0]
  assert.notEqual(first.id,second.id)
  assert.ok(second.story.includes('米粒螺'))
  activity.updateRound('tidepool','private',state=>cmd.saveNarration(state,{entryId:first.id},'我的米粒螺晒着小太阳。'))
  const journal=(await play('查看背包')).body.inventory.journal
  assert.equal(journal[0].story,second.story)
  assert.equal(journal[1].story,'我的米粒螺晒着小太阳。')
  assert.deepEqual(journal[2],old)
})

test('the shopkeeper quotes once per market day; asking preserves the bag and stale prices cannot sell',async t=>{
  const {toggle,play,clock}=fixture(t)
  toggle(true)
  let calls=0
  const model={request:async(url,{body})=>{
    const {messages}=JSON.parse(body)
    const material=JSON.parse(messages[1].content)['本次工具材料']?.[0]
    if (material?.scene) return completion({content:JSON.stringify({text:'捡到'+material.scene.subject+'啦，脚边的小蟹也探了探头。',cited:[]})})
    calls++
    assert.match(messages[0].content,/你只扮演掌柜/)
    assert.match(messages[0].content,/你叫豆姐/)
    const {items}=JSON.parse(messages[1].content)
    assert.equal(items.length,4)
    assert.ok(items.every(s=>s.offers.length===2 && new Set(s.offers).size===2 && s.offers.every(p=>p>=1 && p<=12 && Math.abs(p-s.last)<=2)))
    return completion({content:JSON.stringify({greeting:'鲸鱼，今天蓝纹贝有订单。',quotes:items.map(s=>({
      id:s.id,price:s.offers[1],reason:s.id==='east_fan'?'我正缺蓝纹，给你多一枚。':'我手里的存货正合适。'
    }))})})
  }}
  const [asked]=await Promise.all([play('找掌柜问价',model),play('找掌柜问价',model)])
  assert.equal(calls,1)
  assert.equal(asked.body.inventory.source,'掌柜定价')
  assert.equal(asked.body.inventory.total,0)
  await play('蓝色',model)
  const sale=await play('出售潮纹扇贝',model)
  const price=asked.body.inventory.items.find(s=>s.name==='潮纹扇贝').price
  assert.equal(sale.body.inventory.coins,price)
  await play('蓝色',model)
  clock.at+=86400000
  const stale=await play('出售潮纹扇贝',model)
  assert.match(stale.body.text,/换了今日价牌/)
  assert.equal(stale.body.inventory.coins,price)
  assert.equal(stale.body.inventory.total,1)
  assert.equal(calls,2)
})

test('daily stock and the Beijing pickup budget survive restart, simultaneous picks and a sale',async t=>{
  const {activity,dir,play,toggle,clock}=fixture(t)
  toggle(true)
  activity.updateRound('tidepool','private',()=>({state:{coins:0,inventory:{east_honey:2},recent:[{at:clock.at,title:'蜂蜜螺',detail:'东岸拾贝'}]}}))
  const before=(await play('查看背包')).body.inventory
  assert.equal(before.remaining,9)
  assert.equal(before.items.filter(i=>i.buying).length,4)
  assert.equal(before.items.find(i=>i.name==='蜂蜜螺').buying,false)
  const blocked=await play('出售蜂蜜螺')
  assert.match(blocked.body.text,/今天不收/)
  assert.equal(blocked.body.inventory.total,2)
  const attempts=await Promise.all(Array.from({length:12},()=>play('蓝色',{resolveKey:async()=>''})))
  assert.equal(attempts.filter(r=>r.body.text.includes('今天已经捡满')).length,3)
  const capped=(await play('出售潮纹扇贝')).body.inventory
  assert.equal(capped.total,10)
  assert.equal(capped.remaining,0)
  activity.close()
  const restarted=activityStore(dir.path)
  try {
    const next=input=>play(input,{activity:restarted,resolveKey:async()=>''})
    assert.deepEqual((await next('找掌柜问价')).body.inventory,capped)
    clock.at+=86400000
    const newDay=(await next('白色')).body.inventory
    assert.equal(newDay.remaining,9)
    assert.equal(newDay.total,11)
    assert.equal(newDay.items.filter(s=>s.buying).length,4)
    assert.notDeepEqual(capped.items.filter(s=>s.buying).map(s=>s.name),newDay.items.filter(s=>s.buying).map(s=>s.name))
  } finally {restarted.close()}
})

test('intraday quotes change on settlement; an old offer never sells at a different price',async t=>{
  const {play,toggle,clock}=fixture(t)
  toggle(true)
  const picked=(await play('蓝色')).body.inventory
  await play('蓝色')
  const quote=v=>v.items.find(i=>i.name==='潮纹扇贝').quote
  const opening=quote(picked)
  const seen={price:opening.price,revision:0}
  const sold=(await play('出售潮纹扇贝',{},seen)).body.inventory
  assert.equal(sold.coins,seen.price)
  assert.equal(sold.shopRemaining,19)
  assert.notEqual(quote(sold).price,seen.price)
  assert.equal(quote(sold).revision,1)
  assert.equal(quote(sold).last,seen.price)
  const stale=(await play('出售潮纹扇贝',{},seen)).body
  assert.match(stale.text,/换了报价/)
  assert.deepEqual(stale.inventory,sold)
  assert.deepEqual((await play('找掌柜问价')).body.inventory,sold)
  const next=(await play('出售潮纹扇贝')).body.inventory
  assert.equal(next.coins,seen.price+quote(sold).price)
  assert.equal(next.shopRemaining,18)
  clock.at+=86400000
  assert.equal((await play('找掌柜问价')).body.inventory.shopRemaining,20)
})

test('the shop has a single last slot for the private bag and QQ; closing persists',async t=>{
  const {deps,dir,activity,profile,play,toggle,update}=fixture(t)
  toggle(true)
  update({action:'activity',channel:'qq',enabled:true})
  update({action:'qqGrant',appId:'42',group:'a',member:'owner',role:'owner'})
  const event={appId:'42',group:'a',member:'owner',text:'出售潮纹扇贝',binding:'robot'}
  event.token=qqGrant(profile.read(),event).token
  event.scope=JSON.stringify(['42','a','owner',event.token])
  const group=JSON.stringify(['42','a'])
  const start=(await play('蓝色')).body.inventory
  activity.updateRound('tidepool',group,()=>({state:{inventory:{east_fan:1},recent:[],coins:0}}))
  activity.updateRound('tidepool','market',m=>({state:{...m,book:{...m.book,purchased:19}}}))
  await Promise.all([play('出售潮纹扇贝'),qqGroupChat(deps)(event,[],()=>true)])
  const bags=['private',group].map(scope=>activity.readRound('tidepool',scope))
  assert.equal(bags.reduce((sum,s)=>sum+s.inventory.east_fan,0),1)
  assert.equal(bags.reduce((sum,s)=>sum+s.coins,0),start.items.find(s=>s.name==='潮纹扇贝').price)
  const refused=(await play('出售潮纹扇贝')).body
  assert.match(refused.text,/收满/)
  assert.equal(refused.inventory.shopRemaining,0)
  activity.close()
  const reopened=activityStore(dir.path)
  try { assert.equal(reopened.readRound('tidepool','market').book.purchased,20) } finally {reopened.close()}
})

test('Doujie honours a cached price sheet signed by the former shopkeeper',async t=>{
  const {activity,toggle,play,prompts}=fixture(t)
  toggle(true)
  const {inventory}=(await play('查看背包')).body
  activity.updateRound('tidepool','market',state=>({state:{...state,book:{...state.book,
    greeting:'阿岚在这儿。',quotes:state.book.quotes.map(q=>({...q,reason:'阿岚按原价收。'}))}}}))
  const calls=prompts.length
  const {body}=await play('找掌柜问价')
  assert.equal(prompts.length,calls)
  assert.deepEqual(body.inventory.shopkeeper,{name:'豆姐',portrait:'/dsh-whale/doujie.webp'})
  assert.equal(body.inventory.greeting,'豆姐在这儿。')
  assert.equal(body.inventory.items[0].quote.reason,'豆姐按原价收。')
  assert.deepEqual(body.inventory.items.map(s=>s.price),inventory.items.map(s=>s.price))
  assert.equal(body.inventory.marketDay,inventory.marketDay)
  assert.match(body.text,/我去问了豆姐/)
  assert.doesNotMatch(JSON.stringify(body),/阿岚/)
})

test('closed, asleep and invalid choices leave an empty album',async t=>{
  const {activity,clock,prompts,toggle,play}=fixture(t)
  assert.equal((await play('白色')).code,403)
  toggle(true)
  assert.equal((await play('蓬莱')).code,400)
  clock.at+=12*3600000
  assert.equal((await play('白色')).code,409)
  clock.at+=12*3600000
  assert.deepEqual(activity.collection('tidepool','private').list(),[])
  assert.equal(prompts.length,0)
})

test('without narration picks still explain the actual find and keep the latest three visits, including repeats',async t=>{
  const {activity,dir,play,toggle,clock}=fixture(t)
  toggle(true)
  // Pre-upgrade albums already have IDs but no timestamped visits.
  activity.collection('tidepool','private').add('east_fan')
  for (const [i,color] of ['白色','蓝色','金色','金色'].entries()) {
    clock.at+=60000
    const modelDown=i===2?{request:async()=>new Response('invalid response')}:{resolveKey:async()=>''}
    const {body}=await play(color,modelDown)
    assert.match(body.text,/我在东岸捡到了一枚/)
    assert.match(body.narrationNotice,/收获已保存/)
    assert.doesNotMatch(body.text,/模拟|游戏潮池/)
    assert.equal(body.recent.length,Math.min(3,i+1))
    assert.equal(body.recent[0].at,clock.at)
  }
  activity.close()
  const reopened=activityStore(dir.path)
  try {
    const recent=reopened.updateRound('tidepool','private',state=>({result:state.recent}))
    assert.deepEqual(recent.map(row=>row.title),['蜂蜜螺','蜂蜜螺','潮纹扇贝'])
    assert.match(recent[0].detail,/拾到 1 枚/)
    assert.deepEqual((await play('查看背包',{activity:reopened,resolveKey:async()=>''})).body.recent,recent)
    assert.equal(reopened.updateRound('tidepool','other',state=>({result:state})),null)
  } finally {reopened.close()}
})

test('a committed pick gets one persona-guided scene; menus and history do not narrate',async t=>{
  const {play,toggle,prompts,profile,deps}=fixture(t)
  toggle(true)
  await play('查看背包')
  prompts.length=0
  const {body}=await play('白色')
  assert.equal(prompts.length,1)
  assert.equal(body.text,'我捡到了一枚米粒螺！浪花挠了挠我的尾巴。')
  assert.equal(body.narrationNotice,undefined)
  const [{messages}]=prompts
  assert.match(messages[0].content,/一两句.*小插曲/s)
  const payload=JSON.parse(messages[1].content)
  assert.ok(JSON.stringify(payload).includes(JSON.stringify(profile.read().persona.markdown).slice(1,-1)))
  const {scene}=payload['本次工具材料'][0]
  assert.equal(scene.subject,'米粒螺')
  assert.equal(scene.shore,'东岸')
  assert.ok(scene.motif && scene.tide)
  assert.doesNotMatch(messages[1].content,/此刻模拟/)
  assert.equal(body.inventory.total,1)
  for (const input of ['最近拾贝','去西岸','找掌柜问价']) await play(input)
  assert.equal(prompts.length,1)
  prompts.length=0
  assert.match((await whaleChat(deps)({message:'白色'})).text,/云帽螺.*浪花/)
  assert.equal(prompts.filter(p=>p.response_format).length,1)
})

test('invalid scene text falls back to the committed receipt without replaying the pick',async t=>{
  const {play,toggle}=fixture(t)
  toggle(true)
  await play('查看背包')
  let calls=0
  const {body}=await play('蓝色',{request:async()=>{
    calls++
    return completion({content:JSON.stringify({text:'我捡到了蜂蜜螺！',cited:[]})})
  }})
  assert.equal(calls,1)
  assert.match(body.text,/潮纹扇贝/)
  assert.match(body.narrationNotice,/收获已保存/)
  assert.equal(body.inventory.total,1)
  assert.equal(body.recent.length,1)
})

test('only QQ owners can play and group albums are scoped to bot and group',async t=>{
  const {deps,profile,prompts,toggle,update,play}=fixture(t)
  toggle(true)
  update({action:'activity',channel:'qq',enabled:true})
  const respond=qqGroupChat(deps)
  async function say(appId,group,member,text) {
    const event={appId,group,member,text,binding:'robot'}
    event.token=qqGrant(profile.read(),event).token
    event.scope=JSON.stringify([appId,group,member,event.token])
    return respond(event,[],()=>true)
  }
  for (const [appId,group] of [['42','a'],['42','b'],['43','a']]) update({action:'qqGrant',appId,group,member:'owner',role:'owner'})
  assert.match(await say('42','a','guest','金色'),/当前权限不支持/)
  assert.equal(prompts[0].tools,undefined)
  assert.match(await say('42','a','owner','蓝色'),/潮纹扇贝.*浪花/)
  assert.match(await say('42','a','owner','查看背包'),/1 枚贝壳/)
  for (const [appId,group] of [['42','b'],['43','a']]) assert.match(await say(appId,group,'owner','查看背包'),/0 枚贝壳/)
  assert.match((await play('查看背包')).body.text,/0 枚贝壳/)
})

test('opt-in tide notes use the shared clock, stay local, and pause together with the game',async t=>{
  const {activity,profile,clock,deps,option,toggle}=fixture(t)
  const runner=activityRunner({profile,store:activity,adapters:{},now:deps.now,request:()=>assert.fail('unexpected tide traffic')})
  const note=()=>activity.snapshot(false).jobs.find(job=>job.id==='tidepool.job.tide')
  try {
    toggle(true)
    await runner.tick()
    assert.equal(note(),undefined)
    option('tides',true)
    await runner.tick()
    const first=note()
    assert.match(first.status,/东岸模拟退潮/)
    clock.at+=29*60000
    await runner.tick()
    assert.deepEqual(note(),first)
    clock.at+=60000
    await runner.tick()
    const latest=note()
    assert.match(latest.status,/低潮/)
    clock.at+=12*3600000
    await runner.tick()
    clock.at+=12*3600000
    toggle(false)
    await runner.tick()
    assert.deepEqual(note(),latest)
    assert.deepEqual(activity.collection('tidepool','private').list(),[])
  } finally {runner.stop()}
})
