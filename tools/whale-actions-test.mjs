import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {profileStore} from '../lib/whale-profile.mjs'
import {activityStore,activityRunner} from '../lib/social-activity.mjs'
import {actionRequest,whaleActions,WhaleResting} from '../lib/whale-actions.mjs'
import {agenda,privatePresencePrompt} from '../lib/whale-routine.mjs'
import {whaleLife} from '../lib/whale-life.mjs'
import {socialHandler} from '../lib/social.mjs'
import {chatHandler} from '../lib/whale-chat.mjs'
import {readingJournal} from '../lib/reading-journal.mjs'

const at=clock=>Date.parse('2026-12-04T'+clock+':00+08:00')
function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'whale-rules-'))
  const profile=profileStore(dir), store=activityStore(dir)
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  for (const channel of ['bili','tieba','qq','roam']) profile.update({action:'activity',channel,enabled:true,revision:profile.read().revision})
  const changeSleep=sleep=>profile.update({action:'chatSleep',sleep,revision:profile.read().revision})
  return {profile,store,changeSleep}
}
async function call(handler,body,url='/') {
  const res={writeHead(code){this.code=code},end(raw){this.data=JSON.parse(raw)}}
  await handler({method:body?'POST':'GET',body:JSON.stringify(body),url},res)
  return res
}
test('at 23:49 every registered whale action is blocked, while private mail and earlier records remain accessible',async t=>{
  const {profile,store}=fixture(t)
  const now=()=>at('23:49'),actions=whaleActions(profile,now)
  let attempts=0
  const work=()=>{attempts++;throw Error('unexpected work')}
  assert.ok(actions.list().actions.length>10)
  for (const item of actions.list().actions) {
    assert.equal(item.blocked,'睡眠中',item.id)
    assert.throws(()=>actions.run(item.id,work),WhaleResting)
  }
  const life=whaleLife({profile,activity:store,browse:work,now,resolveKey:work})
  await life.tick()
  assert.throws(()=>life.watch('BV1234567890'),WhaleResting)
  const runner=activityRunner({profile,store,life,now,browse:work,generate:work,refreshSignature:work,wakeChat:work,adapters:{bili:{poll:work},tieba:{poll:work}}})
  t.after(runner.stop)
  await runner.tick()
  await runner.reply({channel:'qq',id:'x',scope:'x',text:'逛B站',at:now()},{respond:work})
  const http=socialHandler({profile,now,readBody:req=>req.body,browse:work,request:work,resolveKey:work})
  profile.update({action:'persona',name:'泡泡',revision:profile.read().revision})
  for (const platform of ['tieba','bili']) {
    for (const suffix of ['','&snapshot=1']) {
      const blocked=await call(http,null,'/?platform='+platform+suffix)
      assert.equal(blocked.code,409)
      assert.match(blocked.data.error,/泡泡/)
      assert.deepEqual(blocked.data.rest,{name:'泡泡',wakeAt:at('08:00')+86400000})
    }
    for (const action of ['read','draft','summary','opinion','suggest','preview'])
      assert.equal((await call(http,{action},'/?platform='+platform)).code,409)
  }
  const chat=chatHandler({profile,activity:store,life,now,readBody:req=>req.body,resolveKey:work,browse:work})
  const thread='a'.repeat(64)
  assert.equal((await call(chat,{thread,action:'open'})).data.presence.asleep,true)
  assert.equal((await call(chat,{thread,requestId:'1'.repeat(32),message:'明天接着聊'})).data.queued,true)
  assert.equal((await call(chat,{thread,action:'history'})).data.queued,1)
  assert.equal(attempts,0)
  assert.deepEqual(store.snapshot().jobs,[])
  assert.equal(readingJournal(profile,store,'2026-12-04').total,0)
})
test('bedtime fences in-flight browser and reader work and daytime sleep edits take effect immediately',async t=>{
  const {profile,store,changeSleep}=fixture(t)
  let clock=at('22:59'),fetches=0
  const now=()=>clock, actions=whaleActions(profile,now)
  const guarded=actionRequest(async()=>{fetches++;return new Response('ok')})
  assert.throws(()=>guarded('test'),/已登记/)
  assert.throws(()=>actions.run('unknown',()=>{}),/未登记/)
  await actions.run('browse.bili',async check=>{
    await guarded('test')
    let pendingSignal
    await actionRequest(async(_url,{signal})=>{pendingSignal=signal})('test')
    changeSleep('22:55-08:00')
    assert.equal(pendingSignal.aborted,true)
    assert.throws(check,WhaleResting)
    assert.throws(()=>guarded('test'),WhaleResting)
  })
  assert.equal(fetches,1)
  changeSleep('23:00-08:00')
  const runner=activityRunner({profile,store,adapters:{},now,life:{tick:()=>{}},browse:async()=>{
    clock=at('23:00');return [{id:'42',title:'过期结果',description:'',url:'https://tieba.baidu.com/p/42'}]
  }})
  t.after(runner.stop)
  await runner.tick()
  assert.deepEqual(store.snapshot().finds,[])
  clock=at('22:59')
  const life=whaleLife({profile,activity:store,now,resolveKey:async()=>'fixture',video:{gather:async()=>{
    clock=at('23:00');return {evidence:{},images:[]}
  }},request:()=>assert.fail('must stop before interpreting the video')})
  await assert.rejects(life.watch('BV1234567890'),WhaleResting)
  assert.equal(store.life.report('BV1234567890'),undefined)
  assert.deepEqual(agenda(now(),'23:00-23:59','seed'),[])
  const [slot]=agenda(now(),'07:00-09:00','seed')
  assert.ok(slot.wake>=at('08:00') && slot.wake<at('09:00'))
  assert.match(privatePresencePrompt(at('15:00'),'13:00-14:00',{count:1,first:at('13:12'),last:at('13:12')}),/起床已有一会儿/)
})
