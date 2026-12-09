import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {activityStore} from '../lib/social-activity.mjs'
import {profileStore} from '../lib/whale-profile.mjs'
import {chatHandler} from '../lib/whale-chat.mjs'
import {whaleLife} from '../lib/whale-life.mjs'
import {readingJournal} from '../lib/reading-journal.mjs'
import {biliUrl} from '../lib/conversation-reading.mjs'
import {callTool,completion} from './chat-model-fixture.mjs'

const day='2026-12-04', at=Date.parse(day+'T12:00:00+08:00')
const thread='a'.repeat(64), other='b'.repeat(64)
const ids=['BV1234567890','BV1234567891','BV1234567892']
const titles=['翻车接力','会躲雨的青蛙','没打开的赛车']
const json=data=>completion({content:JSON.stringify(data)})

test('choose, discuss after restart, and switch reuse the right video; discoveries, viewings and conversations have independent lifetimes',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'whale-video-chat-'))
  const profile=profileStore(dir), gathers=[], voices=[]
  let activity,chat,searches=0,seq=0
  t.after(()=>{activity?.close();rmSync(dir,{recursive:true,force:true})})
  function restart() {
    activity?.close()
    activity=activityStore(dir)
    const life=whaleLife({profile,activity,now:()=>at,resolveKey:async()=>'fixture',video:{gather:async id=>{
      gathers.push(id)
      const first=id===ids[0]
      return {evidence:{aid:'11',title:titles[ids.indexOf(id)],subtitles:first?[{s:14,text:'车翻了，队友刚好接住。'}]:[],
        comments:first?[]:['青蛙还会躲雨'],hotspots:[],frames:[],missing:first?[]:['字幕','画面']},images:[]}
    }},request:async(_,init)=>{
      const payload=JSON.parse(init.body)
      const e=JSON.parse(payload.messages[1].content[0].text).evidence
      return json({summary:e.subtitles[0]?.text || '一条观众评论提到青蛙躲雨',diary:'我惦记着'+e.title,reflection:'想聊一个细节',
        marks:e.subtitles.length?[{kind:'字幕',index:0,note:'队友接住车'}]:[],topic:'游戏',insight:'',score:2,share:''})
    }})
    chat=chatHandler({profile,activity,life,now:()=>at,readBody:req=>req.body,resolveKey:async()=>'fixture',
      browse:()=>{throw Error('unexpected feed')},request:async(url,init)=>{
        const p=JSON.parse(init.body)
        if (url.endsWith('/tools/search')) {
          searches++
          assert.match(p.query,/游戏/)
          return Response.json({results:ids.map((id,i)=>({title:titles[i],url:biliUrl(id),snippet:'候选简介，不是观看心得',rerank_score:2}))})
        }
        const current=p.messages.at(-1).content
        if (p.tools) {
          const focus=JSON.parse(p.messages[1].content).当前视频
          if (current==='再看看别的游戏视频') return completion(callTool('choose_video',{query:'游戏'}))
          if (current==='再换一个') { assert.equal(focus.id,ids[0]); return completion(callTool('choose_video',{query:''})) }
          if (current==='今天日记写了什么') return completion(callTool('read_whale_diary',{day}))
          return completion(callTool('discuss_video'))
        }
        if (p.messages[0].content.startsWith('从候选')) return json({indices:[0,1,2]})
        assert.equal(p.tools,undefined)
        const rows=JSON.parse(p.messages[1].content)['本次工具材料']
        voices.push(rows)
        if (current==='今天日记写了什么') {
          const i=rows.findIndex(r=>r.id===ids[0])
          assert.ok(rows[i].diary)
          return json({text:'今天最惦记的还是队友接车那一下。',cited:[i]})
        }
        const r=rows[0]
        if (!r.id) return json({text:'主人，你指哪一条呀？',cited:[]})
        if (r.id==='BV1234567899') return json({text:'就是落地之前接住球的那一下。',cited:[0]})
        if (r.id===ids[0]) {
          assert.equal(r.level,'读过视频片段')
          assert.equal(r.marks[0].at,14)
          return json({text:current==='哪里有意思'?'十四秒那一下，车翻了，队友偏偏给接住了。':'车翻了还能被队友接住，这配合把我逗乐了。',cited:[0]})
        }
        assert.equal(r.level,'只读到观众讨论')
        return json({text:'有个观众说青蛙还知道躲雨。我只读到了评论，也好奇它怎么躲的。',cited:[0]})
      }})
  }
  async function post(body) {
    const res={writeHead(code){this.code=code},end(raw){this.data=JSON.parse(raw)}}
    await chat({method:'POST',body:JSON.stringify({thread,...body})},res)
    assert.equal(res.code,200,JSON.stringify(res.data))
    return res.data
  }
  const say=(message,token=thread)=>post({message,thread:token,requestId:(++seq).toString(16).padStart(32,'0')})
  restart()
  const first=await say('再看看别的游戏视频')
  assert.equal(first.sources[0].url,biliUrl(ids[0]))
  assert.doesNotMatch(first.text,/候选简介|材料：|https:/)
  assert.equal(activity.recentFinds('bili').length,3)
  assert.deepEqual(activity.life.journal(day).entries.map(r=>r.bvid),[ids[0]])
  assert.deepEqual(activity.discussions(thread,at,at+1).map(r=>r.id),[ids[0]])
  restart()
  profile.update({action:'plugin',id:'bili',enabled:false,revision:profile.read().revision})
  assert.match((await say('哪里有意思')).text,/十四秒/)
  assert.deepEqual(gathers,[ids[0]])
  profile.update({action:'plugin',id:'bili',enabled:true,revision:profile.read().revision})
  assert.equal((await say('哪里有意思',other)).sources.length,0)
  const next=await say('再换一个')
  assert.equal(next.sources[0].url,biliUrl(ids[1]))
  assert.equal(searches,1)
  assert.deepEqual(gathers,ids.slice(0,2))
  const journal=readingJournal(profile,activity,day,{thread}).items
  assert.deepEqual(readingJournal(profile,activity,day,{thread}).counts,{发现:3,读过视频片段:1,只读到观众讨论:1,本段私聊提过:2})
  assert.equal(journal.find(r=>r.id===ids[2]).discovered,true)
  assert.equal(journal.find(r=>r.id===ids[2]).video,undefined)
  assert.equal(journal.find(r=>r.id===ids[2]).discussed,undefined)
  assert.equal(journal.find(r=>r.id===ids[1]).discussed,true)
  assert.equal(readingJournal(profile,activity,day,{thread:other}).items.some(r=>r.discussed),false)
  assert.match((await say('今天日记写了什么')).text,/接车/)
  assert.equal(voices.length,5)

  const token=activity.life.claim(day+'/share',at,at)
  const shared={bvid:'BV1234567899',title:'空中接力',aid:'21',summary:'传球后落地',topic:'游戏',marks:[{kind:'字幕',at:3,note:'接球'}],
    coverage:{字幕:1},score:5,share:'这一传刚好赶在落地前，我想给你看。'}
  activity.life.save(shared,day,at,{slot:day+'/share',token,routine:{share:true,owner:'',channel:'dm'},shareRevision:1})
  const opened=await post({action:'share',bvid:shared.bvid})
  assert.equal(opened.turns.at(-1).answer.text,shared.share)
  assert.equal(opened.turns.at(-1).answer.mentions[0].id,shared.bvid)
  assert.equal((await post({action:'share',bvid:shared.bvid})).turns.length,opened.turns.length)
  restart()
  assert.equal((await say('哪里有意思')).sources[0].url,biliUrl(shared.bvid))
  assert.deepEqual(gathers,ids.slice(0,2))
})
