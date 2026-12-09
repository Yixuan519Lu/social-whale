import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {profileStore} from '../lib/whale-profile.mjs'
import {activityStore} from '../lib/social-activity.mjs'
import {chatHandler} from '../lib/whale-chat.mjs'
import {gameChart} from '../lib/topic-search.mjs'
import {biliUrl,speakFromEvidence} from '../lib/conversation-reading.mjs'
import {spokenText} from '../lib/whale-persona.mjs'
import {callTool,completion} from './chat-model-fixture.mjs'

const day='2026-12-04',at=Date.parse(day+'T12:00:00+08:00')
const ids=['BV1234567890','BV1234567891','BV1234567892']
const ranked=ids.map((bvid,i)=>({bvid,title:['雨里躲猫猫','队友接飞车','太空钓鱼'][i],pubdate:at/1000-60,tname:'单机游戏',desc:'游戏实况'}))

test('popular games open the game chart, carry viewed evidence through a failed retelling, and list without watching',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'whale-game-chart-'))
  const profile=profileStore(dir),activity=activityStore(dir)
  t.after(()=>{activity.close();rmSync(dir,{recursive:true,force:true})})
  const paths=[],watched=[],inputs=[]
  const chat=chatHandler({profile,activity,now:()=>at,readBody:r=>r.body,resolveKey:async()=>'fixture',
    life:{watch:async id=>{
      watched.push(id)
      const report={bvid:id,title:ranked.find(r=>r.bvid===id).title,marks:[{kind:'字幕',at:6,note:'青蛙钻到了叶子下'}],
        coverage:{字幕:1},summary:'下雨那一下，青蛙钻到了叶子底下。'}
      activity.life.save(report,day,at)
      return report
    }},request:async(url,init)=>{
      if (url.includes('api.bilibili.com')) {paths.push(url);return Response.json({code:0,data:{list:ranked}})}
      const p=JSON.parse(init.body),last=p.messages.at(-1).content
      if (p.tools) {
        inputs.push(JSON.parse(p.messages[1].content).当前视频)
        if (last==='哪里有意思') return completion(callTool('discuss_video'))
        if (last==='再换一个') return completion(callTool('choose_video',{query:''}))
        return completion(callTool('browse_game_chart',{mode:last.includes('列出')?'list':'watch'}))
      }
      if (last==='去找找最近有啥热门的游戏视频或者讨论') return completion({content:'{"text":"中断'})
      const rows=JSON.parse(p.messages[1].content)['本次工具材料']
      return completion({content:'```json\n'+JSON.stringify({text:'**'+rows[0].title+'**，我记住啦。',cited:[0]})+'\n```'})
    }})
  let seq=0
  const thread='d'.repeat(64)
  async function say(message) {
    const res={writeHead(status){this.status=status},end(raw){this.data=JSON.parse(raw)}}
    await chat({method:'POST',body:JSON.stringify({message,thread,requestId:(++seq).toString(16).padStart(32,'0')})},res)
    assert.equal(res.status,200,JSON.stringify(res.data))
    return res.data
  }
  const picked=await say('去找找最近有啥热门的游戏视频或者讨论')
  assert.match(picked.text,/青蛙钻到了叶子底下/)
  assert.equal(picked.sources[0].url,biliUrl(ids[0]))
  assert.equal((await say('哪里有意思')).text,'雨里躲猫猫，我记住啦。')
  assert.equal(inputs.at(-1).id,ids[0])
  assert.equal((await say('再换一个')).mentions[0].id,ids[1])
  assert.equal((await say('列出榜单里还没聊过的')).sources[0].url,biliUrl(ids[2]))
  assert.deepEqual(watched,[ids[0],ids[0],ids[1]])
  assert.deepEqual(activity.life.journal(day).entries.map(e=>e.bvid).sort(),ids.slice(0,2))
  assert.equal(activity.recentFinds('bili').length,3)
  assert.equal(paths.length,3)
  assert.ok(paths.every(p=>new URL(p).searchParams.get('rid')==='4'))
})

test('a rejected or stale game chart uses dated web results with unverified popularity; permission loss stops fallback',async ()=>{
  for (const native of [{code:-352},{code:0,data:{list:ranked.map(r=>({...r,pubdate:1500000000}))}}]) {
    const searches=[]
    const result=await gameChart({day,check:()=>{},key:'fixture',exclude:new Set(),request:async(url,opts)=>{
      if (url.includes('api.bilibili.com')) return Response.json(native)
      const p=JSON.parse(opts.body)
      if (url.endsWith('/tools/search')) {
        searches.push(p.query)
        return Response.json({results:[{title:'新作实况',url:'https://m.bilibili.com/video/'+ids[0],date:day,snippet:'新游戏实况',rerank_score:1},
          {title:'旧视频',url:biliUrl(ids[1]),date:'2017-06-09',rerank_score:2}]})
      }
      const candidates=JSON.parse(p.messages[1].content).candidates
      assert.deepEqual(candidates.map(r=>r.title),['新作实况'])
      return completion({content:'{"indices":[0]}'})
    }})
    assert.equal(result.items[0].url,'https://www.bilibili.com/video/'+ids[0])
    assert.match(result.source,/热度未经榜单确认/)
    assert.match(result.issue,/游戏榜/)
    assert.deepEqual(searches,['游戏视频 实况或玩法 after:2026-11-27 site:bilibili.com'])
  }
  let hits=0
  const revival=await gameChart({day,key:'fixture',exclude:new Set(),check:()=>{},request:async()=>Response.json({code:0,
    data:{note:'统计 2026年12月1日 至 2026年12月4日 的数据',list:ranked.map(r=>({...r,pubdate:1500000000}))}})})
  assert.equal(revival.source,'B 站游戏分区排行榜')
  assert.equal(revival.items.length,3)
  await assert.rejects(gameChart({day,key:'fixture',exclude:new Set(),check:()=>{throw Error('rest')},request:()=>{hits++;return Response.json({code:-352})}}),/rest/)
  assert.equal(hits,1)
})

test('chat formatting preserves code, and inaccessible sources are not retold as completed viewings',async ()=>{
  const code='```md\n## 我写的示例\n**保留**\n```'
  assert.equal(spokenText('**B 站看了两条**\n- 青蛙躲雨\n'+code+'\n`a ** b`'), 'B 站看了两条\n• 青蛙躲雨\n'+code+'\n`a ** b`')
  const reply=await speakFromEvidence([{level:'只看到标题简介',id:ids[0],platform:'bili',url:biliUrl(ids[0]),title:'青蛙躲雨',topic:'近期热门游戏视频',
    issue:'游戏榜暂时未核实',source:'网页检索',status:'这次没取到视频内容'}],{persona:'小鲸鱼',message:'逛逛b站热门游戏视频',history:[],
    key:'fixture',request:()=>new Response(null,{status:502})})
  assert.match(reply.text,/榜.*没核实.*还没看到片段/)
  assert.equal(reply.sources[0].url,biliUrl(ids[0]))
})
