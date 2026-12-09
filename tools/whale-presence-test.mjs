import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { profileStore } from '../lib/whale-profile.mjs'
import { activityStore, activityRunner } from '../lib/social-activity.mjs'
import { chatHandler } from '../lib/whale-chat.mjs'
import { chatPresence } from '../lib/whale-routine.mjs'
import { callTool, completion } from './chat-model-fixture.mjs'

const clock = s => Date.parse('2026-12-'+s+':00+08:00')
const thread = 'a'.repeat(64)
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'whale-presence-'))
  const profile = profileStore(dir)
  const stores = []
  const calls = []
  const f = {time:clock('04T12:00'),roll:0.1,respond:async payload=>({content:payload.tools?'收到留言':JSON.stringify({text:'主人，你觉得星图上哪颗最好认？',reading:0})})}
  function host() {
    const activity = activityStore(dir)
    stores.push(activity)
    const chat = chatHandler({profile,activity,now:()=>f.time,random:()=>f.roll,resolveKey:async()=>'fixture',readBody:req=>req.body,
      request:async(_,options)=>{
        const payload=JSON.parse(options.body)
        calls.push(payload)
        return completion(await f.respond(payload))
      }})
    async function post(body) {
      const res={writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
      await chat({method:'POST',body:JSON.stringify({thread,...body})},res)
      assert.equal(res.status,200,JSON.stringify(res.data))
      return res.data
    }
    return {activity,chat,post,history:()=>post({action:'history'}),open:()=>post({action:'open'}),
      send:(message,n)=>post({message,requestId:n.toString(16).padStart(32,'0')})}
  }
  t.after(()=>{for (const a of stores) a.close();fs.rmSync(dir,{recursive:true,force:true})})
  return Object.assign(f,{dir,profile,host,calls})
}

test('Beijing sleep crosses midnight; user can also sleep during the day independently of video windows',t=>{
  for (const [hour,asleep,next] of [['04T22:59',false,'04T23:00'],['04T23:00',true,'05T08:00'],['05T00:00',true,'05T08:00'],['05T08:00',false,'05T23:00']]) {
    assert.deepEqual(chatPresence(clock(hour)),{asleep,changesAt:clock(next)})
  }
  assert.equal(chatPresence(clock('04T12:00'),'11:00-13:00').asleep,true)
  const {profile,dir}=fixture(t)
  profile.update({action:'chatSleep',sleep:'01:00-09:15',revision:0})
  const {sleep,...legacy}=profile.read().routine
  profile.update({action:'routine',revision:1,...legacy,windows:'12:00-13:00'})
  assert.equal(profileStore(dir).read().routine.sleep,sleep)
  assert.throws(()=>profile.update({action:'chatSleep',sleep:'08:00-08:00',revision:2}))
})

test('upgrading a prior private transcript preserves the conversation and allows multiple sleeping letters',async t=>{
  const f=fixture(t)
  const legacy=new DatabaseSync(path.join(f.dir,'whale-activity.sqlite'))
  try {
    legacy.exec(`CREATE TABLE private_turns (id INTEGER PRIMARY KEY AUTOINCREMENT,thread TEXT NOT NULL,request TEXT NOT NULL,
      at INTEGER NOT NULL,question TEXT,answer TEXT,contextual INTEGER DEFAULT 0,UNIQUE(thread,request));
      CREATE UNIQUE INDEX private_pending ON private_turns(thread) WHERE answer IS NULL;`)
    legacy.prepare('INSERT INTO private_turns(thread,request,at,question,answer,contextual) VALUES(?,?,?,?,?,1)')
      .run(createHash('sha256').update(thread).digest('hex'),'1'.repeat(32),f.time,'昨天呢？',JSON.stringify({text:'昨天聊了天文。',sources:[{title:'观星',url:'https://www.bilibili.com/video/BV1234567890/'}]}))
  } finally {legacy.close()}
  f.time=clock('04T23:30')
  const host=f.host()
  await host.send('记下第一个问题',1)
  await host.send('还有第二个问题',2)
  const page=await host.history()
  assert.equal(page.turns[0].answer.text,'昨天聊了天文。')
  assert.equal(host.activity.discussions(thread,0,f.time+1)[0].id,'BV1234567890')
  assert.equal(host.activity.life.report('BV1234567890'),undefined)
  assert.equal(page.queued,2)
  assert.equal(f.calls.length,0)
})

test('opening is grounded, remembered by only its thread, and yields to a message sent during generation',async t=>{
  const f=fixture(t),a=f.host(),b=f.host()
  a.activity.remember('tieba',{id:'s',title:'手绘星图',description:'找北极星',url:'https://tieba.baidu.com/p/42'},f.time)
  const [one,two]=await Promise.all([a.open(),b.open()])
  assert.equal(f.calls.length,1)
  assert.equal(one.turns[0].kind,'topic')
  assert.equal(one.turns[0].question,null)
  assert.equal(two.turns.length,0)
  const source=JSON.parse(f.calls[0].messages.at(-1).content)
  assert.equal(source.readings[0].title,'手绘星图')
  assert.equal(f.calls[0].tools,undefined)
  await a.send('你刚才问哪颗？',1)
  assert.ok(f.calls[1].messages.some(m=>m.role==='assistant' && m.content.includes(one.turns[0].answer.text) && m.content.includes('/p/42')))
  await a.open()
  assert.equal(f.calls.length,2)
  const other=await a.post({action:'history',thread:'b'.repeat(64)})
  assert.deepEqual(other.turns,[])
  f.time+=4*3600000
  f.roll=0.9
  assert.equal((await a.open()).waiting,true)
  assert.equal((await b.open()).waiting,true)
  assert.equal(f.calls.length,2)
  f.time+=4*3600000
  f.roll=0.1
  const gate=Promise.withResolvers(), started=Promise.withResolvers()
  f.respond=async payload=>{
    if (payload.tools) return {content:'主人先说，我在听。'}
    started.resolve();await gate.promise;return {content:'{"text":"迟到的开场","reading":null}'}
  }
  const late=a.open()
  await started.promise
  await b.send('先说一件事',2)
  gate.resolve()
  const page=await late
  assert.doesNotMatch(JSON.stringify(page),/迟到的开场/)
  assert.equal(page.waiting,false)
})

test('night letters survive restart and a failed wake attempt, then two hosts make one combined reply without any open client',async t=>{
  const f=fixture(t)
  let a=f.host()
  f.time=clock('04T23:01')
  const night=await a.open()
  assert.equal(night.presence.asleep,true)
  assert.equal(night.waiting,false)
  const words=['昨晚看到一张星图。'.repeat(110),'明早想一起找北极星。'.repeat(75)]
  for (const [i,word] of words.entries()) await a.send(word,i+1)
  await a.send(words[0],1)
  await a.send('SESSDATA=secret-value',3)
  assert.equal((await a.history()).queued,3)
  await a.chat.wake()
  assert.equal(f.calls.length,0)
  a.activity.close()
  a=f.host()
  const b=f.host()
  const raw=new DatabaseSync(path.join(f.dir,'whale-activity.sqlite'))
  try {assert.doesNotMatch(JSON.stringify(raw.prepare('SELECT * FROM private_turns').all()),/secret-value/)} finally {raw.close()}
  f.time=clock('05T08:00')
  f.respond=async()=>{throw Error('offline')}
  await a.chat.wake()
  assert.equal((await a.history()).queued,3)
  await b.chat.wake()
  assert.equal(f.calls.length,1)
  f.time+=15*60000
  const started=Promise.withResolvers(), finish=Promise.withResolvers()
  f.respond=async()=>{started.resolve();await finish.promise;return {content:'一起找北极星。'}}
  const runner=activityRunner({profile:f.profile,store:a.activity,adapters:{},wakeChat:a.chat.wake,now:()=>f.time})
  t.after(runner.stop)
  const tick=runner.tick()
  await started.promise
  await b.chat.wake()
  assert.equal(f.calls.length,2)
  finish.resolve()
  await tick
  const page=await b.open()
  assert.equal(page.queued,0)
  assert.deepEqual(page.turns.map(row=>row.question),[...words,'账号与连接',null])
  assert.deepEqual(page.turns.filter(r=>r.answer).map(r=>r.answer.text),['一起找北极星。'])
  assert.equal(f.calls[1].messages.at(-1).content,[...words,'账号与连接'].join('\n'))
  assert.match(f.calls[1].messages[0].content,/刚睡醒/)
  assert.match(f.calls[1].messages[0].content,/23:01/)
  assert.match(f.calls[1].messages[0].content,/08:15/)
  assert.equal(page.canOpen,false)
  f.time+=6*3600000
  assert.equal((await b.history()).canOpen,false,'show the unread wake reply first, even when the user returns in the afternoon')
  assert.equal((await b.open()).canOpen,false)
  await a.chat.wake()
  assert.equal(f.calls.length,2)
})

test('a conversation crossing bedtime becomes one queued letter; the tool synthesis receives the wake context',async t=>{
  const f=fixture(t),host=f.host()
  f.time=clock('04T22:59')
  f.respond=async()=>{f.time=clock('04T23:00');return {content:'太迟的回答'}}
  const question='手账里有什么？'
  assert.equal((await host.send(question,1)).queued,true)
  assert.equal((await host.send(question,1)).queued,true)
  assert.equal((await host.history()).queued,1)
  f.time=clock('05T08:02')
  f.respond=async p=>{
    if (p.tools) return callTool('today_readings')
    assert.match(p.messages[0].content,/刚睡醒/)
    assert.match(p.messages[0].content,/22:59/)
    return {content:JSON.stringify({text:'主人，刚翻到你那句问手账的话。今天还没有新记录呢。',cited:[]})}
  }
  await host.chat.wake()
  assert.match((await host.history()).turns.at(-1).answer.text,/刚翻到/)
  assert.doesNotMatch(JSON.stringify(await host.history()),/太迟的回答/)
})
