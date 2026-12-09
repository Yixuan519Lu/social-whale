import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { profileStore } from '../lib/whale-profile.mjs'
import { activityStore } from '../lib/social-activity.mjs'
import { agenda, calendarDay, timeWindows } from '../lib/whale-routine.mjs'
import { whaleLife, watchText } from '../lib/whale-life.mjs'
import { interestDetails } from '../lib/interest-learning.mjs'
import { biliVideoClient } from '../lib/bili-video.mjs'
import { privateTools, readingTools, parseCalls } from '../lib/chat-tools.mjs'

const ids = ['BV1234567890','BV1234567891','BV1234567892','BV1234567893']
const day = '2026-12-04'
const noon = Date.parse(day+'T12:00:00+08:00')
function sample(bvid) {
  return {evidence:{bvid,aid:'1234',title:'观星 '+bvid,part:'第一段',description:'怎样认识冬夜星空',
    subtitles:[{s:12,text:'十二秒看见冬季大三角'}],comments:['很清楚'],hotspots:[],frames:[],missing:[]},images:[]}
}
function interpretation() {
  return {summary:'介绍冬季大三角。',diary:'今天我学会了认星。',reflection:'下次想比较同一片星空。',
    marks:[{kind:'字幕',index:0,note:'十二秒处介绍了三颗星。'},{kind:'字幕',index:200,note:'不存在'}],
    topic:'天文',insight:'可以用星星辨认季节。',memory:'喜欢用不同的星图核对星空。',
    interestCandidates:[{topic:'冬季认星',reason:'下次想跟着三颗星找星座。',markIndex:0,evidence:42,focus:21,reuse:11},{topic:'无依据的主题',reason:'没有对应字幕',markIndex:1,evidence:50,focus:30,reuse:20}],score:5,share:'这段教你找到冬季大三角。'}
}
function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(),'whale-life-'))
  const profile = profileStore(dir)
  const update = change => profile.update({...change,revision:profile.read().revision})
  const context = {time:noon,calls:[],posts:[],selections:[],gather:async id=>sample(id),
    send:async row=>{assert.ok(row.canSend()); assert.ok(row.dispatch()); context.posts.push(row); return '1234567890'},
    interpret:interpretation}
  let activity, life
  function restart() {
    activity?.close()
    activity=activityStore(dir)
    life=whaleLife({profile,activity,now:()=>context.time,resolveKey:async()=>context.key,
      browse:async()=>ids.map(id=>({id,title:'星空 '+id,description:'介绍',url:'https://www.bilibili.com/video/'+id+'/'})),
      video:{gather:(...args)=>context.gather(...args),share:r=>context.send(r)},
      request:async(_,options)=>{
        const {messages}=JSON.parse(options.body)
        const prompt=messages[0].content
        context.calls.push(prompt)
        let answer
        if (prompt.includes('"index":')) {
          context.selections.push(JSON.parse(messages[1].content))
          answer={index:0}
        } else if (prompt.includes('回答具体问题')) answer={answer:'字幕 0:12 提到了冬季大三角。'}
        else answer=await context.interpret(messages)
        return Response.json({choices:[{message:{content:JSON.stringify(answer)}}]})
      }})
  }
  restart()
  context.key='fixture-model'
  const schedule=()=>{const r=profile.read().routine;return agenda(context.time,r.windows,activity.life.device(),r.sleep,r.dailyVideos)}
  t.after(()=>{ activity.close(); rmSync(dir,{recursive:true,force:true}) })
  return {context,profile,update,restart,schedule,get life(){return life},get store(){return activity.life},tags:()=>interestDetails(profile,activity,'bili',context.time),
    enable(owner='345'){update({action:'activity',channel:'roam',enabled:true});update({action:'routine',...profile.read().routine,owner})}}
}

test('daily plan, calendar dates and private tool scopes',()=>{
  assert.ok(calendarDay('2024-02-29'))
  assert.equal(calendarDay('2026-02-29'),false)
  assert.equal(timeWindows('10:00-11:00,10:50-11:50'),null)
  assert.equal(timeWindows('23:00-01:00'),null)
  const plan=agenda(noon,'20:00-22:00,11:30-13:00','device123')
  assert.equal(plan.length,2)
  assert.deepEqual(plan,agenda(noon+200000,'11:30-13:00,20:00-22:00','device123'))
  assert.ok(plan.every(s=>s.id.startsWith(day) && s.wake<s.end))
  const call={function:{name:'read_whale_diary',arguments:JSON.stringify({day})}}
  assert.equal(parseCalls([call],privateTools)[0].day,day)
  assert.throws(()=>parseCalls([call],readingTools))
})

test('two scheduled readings survive restart and produce a sourced memory and two DM receipts',async t=>{
  const f=fixture(t)
  assert.equal(f.profile.read().routine.channel,'dm')
  const slots=f.schedule()
  f.context.time=slots[0].wake
  await f.life.tick()
  assert.equal(f.context.calls.length,0)
  f.enable()
  await Promise.all([f.life.tick(),f.life.tick()])
  assert.equal(f.context.posts.length,1)
  assert.match(f.context.selections[0].persona.markdown,/## 浏览与分享/)
  assert.equal(f.context.posts[0].channel,'dm')
  let book=f.life.book(day)
  assert.equal(book.memories.length,0)
  assert.equal(book.entries[0].diary,interpretation().diary)
  assert.equal(book.entries[0].reflection,interpretation().reflection)
  assert.deepEqual(book.entries[0].marks.map(m=>m.at),[12])
  assert.deepEqual(f.store.report(ids[0]).interestCandidates,[{topic:'冬季认星',reason:'下次想跟着三颗星找星座。',markIndex:0,evidence:'十二秒处介绍了三颗星。',scores:[42,21,11],total:74}])
  assert.equal(book.entries[0].transcript,undefined)
  assert.match(watchText(f.store.report(ids[0])),/字幕 0:12/)
  assert.equal(book.shares[0].status,'平台已接收')
  assert.equal(book.shares[0].receipt,'1234567890')
  f.restart()
  assert.deepEqual(f.schedule(),slots)
  await f.life.tick()
  assert.equal(f.context.posts.length,1)
  f.context.time=slots[1].wake
  await f.life.tick()
  book=f.life.book(day)
  assert.equal(book.entries.length,2)
  assert.equal(f.tags().topics[0].count,2)
  assert.equal(f.tags().progress.pending,0)
  assert.equal(f.context.calls.length,4) // One selection and one deep read for each video.
  assert.equal(book.memories[0].count,2)
  assert.deepEqual(book.memories[0].sources.map(s=>s.bvid),[ids[1],ids[0]])
  assert.deepEqual(book.rounds.map(r=>r.status),['已记入手账','已记入手账'])
  f.context.time+=86400000
  f.context.time=f.schedule()[0].wake
  await f.life.tick()
  assert.ok(f.context.selections.at(-1).memories[0].includes('星图'))
  f.update({action:'routine',...f.profile.read().routine,windows:'05:00-07:00'})
  assert.deepEqual(f.life.book(day).agenda.map(s=>s.wake),slots.map(s=>s.wake))
  f.store.forget('天文')
  assert.equal(f.life.book(day).memories.length,0)
  f.restart()
  assert.equal(f.store.memories().length,0)
  const before=f.context.calls.length
  const cached=await f.life.watch(ids[0])
  assert.equal(f.context.calls.length,before)
  assert.match(await f.life.answer(cached,'什么时候提到了星空？','fixture'),/0:12/)
  assert.equal(f.context.posts.length,3)
})

test('daily viewing budget splits awake windows, survives restart and fences changes during a viewing',async t=>{
  const f=fixture(t)
  f.enable('')
  const set=r=>f.update({action:'routine',...f.profile.read().routine,...r})
  set({dailyVideos:4,windows:'09:00-10:00,14:00-15:00'})
  for (const value of [-1,13,1.5,'2',null]) assert.throws(()=>set({dailyVideos:value}),/整数/)
  const slots=f.schedule()
  assert.equal(slots.length,4)
  assert.deepEqual(slots.map(s=>s.id),['/0','/0.1','/1','/1.1'].map(id=>day+id))
  assert.ok(slots.slice(1).every((s,i)=>s.wake>=slots[i].end))
  for (const s of slots.slice(0,2)) { f.context.time=s.wake;await f.life.tick() }
  assert.equal(f.store.watchedOn(day),2)
  f.restart()
  set({dailyVideos:1,windows:'16:00-17:00'})
  const before=f.context.calls.length
  f.context.time=f.schedule()[0].wake
  await f.life.tick()
  assert.equal(f.context.calls.length,before)
  await f.life.watch(ids[2])
  assert.equal(f.store.watchedOn(day),2)
  set({dailyVideos:0})
  assert.deepEqual(f.schedule(),[])
  f.context.time+=86400000
  set({dailyVideos:2})
  f.context.time=f.schedule()[0].wake
  f.context.gather=async id=>{set({dailyVideos:0});return sample(id)}
  await f.life.tick()
  assert.equal(f.store.watchedOn('2026-12-05'),0)
  assert.equal(f.life.book('2026-12-05').entries.length,0)
})

test('daily budget counts successful slots transactionally and ignores hand-selected video duplicates',t=>{
  const f=fixture(t),routine={...f.profile.read().routine,dailyVideos:1,share:false}
  const save=(slot,bvid)=>{
    const token=f.store.claim(slot,noon,noon)
    return f.store.save({bvid,title:bvid,marks:[]},day,noon,{slot,token,routine})
  }
  f.store.save({bvid:ids[0],title:'手动看片',marks:[]},day,noon)
  save(day+'/0',ids[0])
  assert.equal(f.store.watchedOn(day),0)
  save(day+'/1',ids[1])
  save(day+'/2',ids[2])
  assert.equal(f.store.watchedOn(day),1)
  assert.equal(f.store.report(ids[2]),undefined)
  assert.ok(f.store.rounds(day).some(r=>r.status==='已到每日观影上限'))
})

test('ambiguous dispatch is never sent again or changed into a public comment',async t=>{
  const f=fixture(t)
  f.enable()
  f.context.time=f.schedule()[0].wake
  let posts=0
  f.context.send=async row=>{assert.equal(row.channel,'dm');assert.ok(row.dispatch());posts++;throw Error('socket closed')}
  await f.life.tick()
  assert.equal(f.life.book(day).shares[0].status,'已发起，待核实')
  f.restart()
  f.update({action:'routine',...f.profile.read().routine,channel:'at'})
  await f.life.tick()
  assert.equal(posts,1)
})

test('pausing during a read cancels the round; changing recipient during a read cannot redirect a recommendation',async t=>{
  const f=fixture(t)
  f.enable()
  const slots=f.schedule()
  f.context.time=slots[0].wake
  f.context.gather=async id=>{f.update({action:'activity',channel:'roam',enabled:false});return sample(id)}
  await f.life.tick()
  assert.equal(f.life.book(day).entries.length,0)
  f.update({action:'activity',channel:'roam',enabled:true})
  f.context.time=slots[1].wake
  f.context.gather=async id=>{f.update({action:'routine',...f.profile.read().routine,owner:'888'});return sample(id)}
  await f.life.tick()
  assert.equal(f.life.book(day).entries.length,1)
  assert.equal(f.life.book(day).shares.length,0)
  assert.equal(f.context.posts.length,0)
})

test('unavailable vision falls back to text and shallow evidence cannot trigger a share',async t=>{
  const f=fixture(t)
  f.enable()
  f.context.time=f.schedule()[0].wake
  f.context.gather=async id=>{
    const result=sample(id)
    result.evidence.frames=[{start:2,end:10,columns:2}]
    result.evidence.subtitles=[]
    result.evidence.missing=['字幕']
    result.images=[{type:'image_url',image_url:{url:'data:image/jpeg;base64,/9g='}}]
    return result
  }
  f.context.interpret=messages=>{
    if (Array.isArray(messages[1].content)) throw Error('vision temporarily unavailable')
    assert.ok(JSON.parse(messages[1].content).evidence.frames.length===0)
    return interpretation()
  }
  await f.life.tick()
  const book=f.life.book(day)
  assert.equal(book.entries[0].coverage['画面'],0)
  assert.ok(book.entries[0].missing.includes('画面模型调用失败'))
  assert.equal(book.shares.length,0)
  assert.equal(book.entries[0].marks.length,0)
})

test('no key stores ordinary recommendations and does not reread them each slot',async t=>{
  const f=fixture(t)
  f.enable()
  f.context.key=''
  for (const slot of f.schedule()) { f.context.time=slot.wake; await f.life.tick() }
  assert.equal(f.context.calls.length,0)
  assert.equal(f.life.book(day).entries.length,0)
  assert.equal(f.store.memories().length,0)
  f.context.key='configured'
  f.context.time+=86400000
  f.context.time=f.schedule()[0].wake
  await f.life.tick()
  assert.equal(f.context.posts[0].bvid,ids[2])
})

test('a scheduled Bilibili viewing that reaches bedtime leaves no viewing, diary or share',async t=>{
  const f=fixture(t)
  f.enable()
  f.update({action:'routine',...f.profile.read().routine,windows:'22:45-23:59'})
  f.context.time=f.life.schedule(day).agenda[0].wake
  assert.ok(f.context.time<Date.parse(day+'T23:00:00+08:00'))
  f.context.gather=async id=>{f.context.time=Date.parse(day+'T23:49:00+08:00');return sample(id)}
  await f.life.tick()
  await f.life.tick()
  assert.deepEqual(f.life.book(day).entries,[])
  assert.deepEqual(f.life.book(day).shares,[])
  assert.deepEqual(f.context.posts,[])
  assert.equal(f.context.calls.length,1,'only selection happened while awake')
})

test('three windows produce at most two inbox recommendations; manual watches never enqueue a delivery',async t=>{
  const f=fixture(t)
  f.enable('')
  f.update({action:'routine',...f.profile.read().routine,dailyVideos:3,windows:'08:00-10:00,12:00-14:00,18:00-20:00'})
  for (const slot of f.schedule()) {
    f.context.time=slot.wake
    await f.life.tick()
  }
  const before=f.life.book(day)
  assert.equal(before.entries.length,3)
  assert.equal(before.shares.length,2)
  assert.ok(before.shares.every(s=>s.status==='已收入挂件'))
  assert.equal(f.store.latestShare().day,day)
  await f.life.watch(ids[3])
  assert.equal(f.life.book(day).entries.length,4)
  assert.equal(f.life.book(day).shares.length,2)
  assert.equal(f.context.posts.length,0)
})

test('expiry of a lease fences out an abandoned reader; a resumed second attempt can complete',t=>{
  const f=fixture(t)
  const [slot]=f.schedule()
  const first=f.store.claim(slot.id,slot.wake,slot.wake)
  const second=f.store.claim(slot.id,slot.wake+310000,slot.wake)
  assert.ok(first && second && first!==second)
  assert.equal(f.store.finish(slot.id,first,'已记入手账'),false)
  assert.ok(f.store.finish(slot.id,second,'稍后再试'))
  assert.equal(f.life.book(day).rounds[0].status,'本时段读取失败')
})

const wbi_img={img_url:'https://i0.hdslb.com/0123456789abcdef0123456789abcdef.png',sub_url:'https://i0.hdslb.com/fedcba9876543210fedcba9876543210.png'}
const secret=async name=>name.endsWith('CSRF')?'1'.repeat(32):'fake-session'
test('Bilibili reader attaches credentials only to API requests and preserves sampled evidence',async()=>{
  const requests=[]
  const video=biliVideoClient(secret,async(raw,options)=>{
    const u=new URL(raw)
    requests.push(u)
    if (u.hostname!=='api.bilibili.com') {
      assert.equal(options.headers.Cookie,undefined)
      if (u.pathname.endsWith('.json')) return Response.json({body:[{from:12,content:'蓝色天空'}]})
      if (u.pathname.endsWith('.xml')) return new Response('<d p="14.1,1">蓝</d><d p="23,1">天空</d>')
      return new Response(Buffer.from([255,216,255,217]))
    }
    assert.equal(options.headers.Cookie,'SESSDATA=fake-session')
    let data
    if (u.pathname.endsWith('/view')) data={bvid:ids[0],aid:'123',cid:'345',title:'天空',pages:[{part:'第一分P'}]}
    if (u.pathname.endsWith('/nav')) data={wbi_img}
    if (u.pathname.endsWith('/v2')) {
      assert.match(u.searchParams.get('w_rid'),/^[0-9a-f]{32}$/)
      data={subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'https://i0.hdslb.com/caption.json'}]}}
    }
    if (u.pathname.endsWith('/reply')) data={replies:[{content:{message:'很好看'}}]}
    if (u.pathname.endsWith('/videoshot')) data={image:['//i0.hdslb.com/0.jpg','//i0.hdslb.com/1.jpg'],img_x_len:2,img_y_len:1,index:[0,6,12,18]}
    return Response.json({code:0,data})
  })
  const {evidence,images}=await video.gather(ids[0],true)
  assert.equal(images.length,2)
  assert.equal(evidence.frames[1].start,12)
  assert.deepEqual(evidence.hotspots[0],{s:0,count:2,example:'蓝'})
  assert.equal(evidence.subtitles[0].s,12)
  assert.deepEqual(evidence.missing,[])
  assert.equal(requests.length,9)
})

test('Bilibili shares address the configured UID, choose exactly one channel and preserve full receipts',async()=>{
  const writes=[]
  const client=biliVideoClient(secret,async(raw,options)=>{
    const u=new URL(raw)
    if (u.pathname.endsWith('/nav')) return Response.json({code:0,data:{mid:789,isLogin:true,wbi_img}})
    if (u.pathname.endsWith('/info')) {
      assert.equal(u.searchParams.get('mid'),'345')
      return Response.json({code:0,data:{mid:345,name:'接收鲸鱼'}})
    }
    writes.push({u,...options})
    return new Response('{"code":0,"data":{"msg_key":9999999999999999999,"rpid":8888888888888888888}}')
  })
  const args={owner:'345',aid:'1234',bvid:ids[0],title:'天空',reason:'分享 @别人',device:'device',canSend:()=>true,dispatch:()=>true}
  assert.equal(await client.share({...args,channel:'dm'}),'9999999999999999999')
  assert.equal(writes[0].body.get('msg[receiver_id]'),'345')
  assert.equal(writes[0].u.hostname,'api.vc.bilibili.com')
  assert.match(JSON.parse(writes[0].body.get('msg[content]')).content,/www.bilibili.com\/video\/BV/)
  assert.equal(await client.share({...args,channel:'at'}),'8888888888888888888')
  assert.equal(writes[1].u.pathname,'/x/v2/reply/add')
  assert.match(writes[1].u.searchParams.get('w_rid'),/^[a-f0-9]{32}$/)
  assert.equal(writes[1].body.get('message'),'@接收鲸鱼 【AI鲸鱼】分享 ＠别人')
  await assert.rejects(client.share({...args,channel:'dm',owner:'789'}),/不同/)
  await assert.rejects(client.share({...args,channel:'at',canSend:()=>false}),/变更/)
  assert.equal(writes.length,2)
})
