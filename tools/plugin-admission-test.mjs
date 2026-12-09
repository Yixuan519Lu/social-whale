import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { stageExample } from './fixtures/stage-plugin.mjs'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { buildCatalog, plugins, catalogView, pluginOptions } from '../lib/whale-plugins.mjs'
import { profileStore, defaults } from '../lib/whale-profile.mjs'
import { activityStore } from '../lib/social-activity.mjs'
import { actionRequest, whaleActions } from '../lib/whale-actions.mjs'
import { availableTools, parseCalls, privateTools } from '../lib/chat-tools.mjs'
import { readForConversation } from '../lib/conversation-reading.mjs'
import example from './fixtures/plugins/shellprobe-example.mjs'

const root=path.resolve(import.meta.dirname,'..')
const noon=Date.parse('2026-12-05T12:00:00+08:00')
const set=(store,change)=>store.update({...change,revision:store.read().revision})
const toggle=(store,id,enabled)=>set(store,{action:'plugin',id,enabled})
const names=tools=>tools.map(t=>t.function.name)
const testDir=()=>fs.mkdtempDisposableSync(path.join(os.tmpdir(),'whale-admission-'))

// Every new module contributes deterministic input, mocked transport and expected evidence.
// Run all declared commands through the real dispatcher, even when their feature suite passes.
async function checkExamples(plugin,cases,{store,actions,dispatch,options,activity}) {
  assert.ok(Array.isArray(cases) && cases.length)
  assert.deepEqual([...new Set(cases.map(c=>c.command))].sort(),plugin.commands.map(c=>c.name).sort())
  for (const c of cases) {
    assert.equal(typeof c.input,'string')
    assert.ok(c.expectedEvidence?.trim())
    const action=plugin.id+'.'+c.command
    let calls=0
    const request=async(...args)=>{calls++;assert.ok(c.request,'unexpected external request');return c.request(...args)}
    const execute=()=>actions.run(action,check=>dispatch({name:c.command,input:c.input},{
      request,check,day:'2026-12-05',at:noon,options:options(store.read(),plugin.id),sharedRound:(id,fn)=>activity.updateRound(id,'market',fn),collectionFor:id=>activity.collection(id,'private'),updateRound:(id,fn,opts)=>activity.updateRound(id,'private',fn,opts)
    }))
    toggle(store,plugin.id,false)
    assert.throws(execute)
    assert.equal(calls,0)
    toggle(store,plugin.id,true)
    const rows=await execute()
    assert.equal(rows[0].summary,c.expectedEvidence)
    assert.equal(calls,c.requests,'declared request count')
  }
}
for (const plugin of plugins.filter(p=>p.entry==='command')) {
  test(plugin.id+' command acceptance examples',async()=>{
    const dir=testDir()
    const activity=activityStore(dir.path)
    try {
      const {default:cases}=await import('./fixtures/plugins/'+plugin.id+'-cases.mjs')
      const store=profileStore(dir.path)
      await checkExamples(plugin,cases,{store,activity,actions:whaleActions(store,()=>noon),dispatch:readForConversation,options:pluginOptions})
    } finally {activity.close();dir.remove()}
  })
}

test('every shipped module has an owner, an implementation and an executable acceptance file',()=>{
  const files=fs.readdirSync(path.join(root,'lib/plugins')).sort()
  assert.deepEqual(files,plugins.map(p=>p.id+'.mjs').sort())
  const actions=whaleActions({read:defaults},()=>noon).list().actions
  for (const plugin of plugins) {
    assert.ok(fs.statSync(path.join(root,'tools',plugin.test)).isFile())
    for (const action of plugin.actions) assert.ok(actions.some(a=>a.id===action),action)
    for (const tool of plugin.tools) assert.ok(names(privateTools).includes(tool),tool)
  }
})

test('every shipped plugin has a guide linked from the plugin directory',()=>{
  const docs=path.join(root,'docs/plugins')
  const index=fs.readFileSync(path.join(docs,'README.md'),'utf8')
  for (const plugin of plugins) {
    const guide=plugin.category+'/'+plugin.id+'/README.md'
    assert.ok(index.includes(']('+guide+')'),'missing directory entry: '+guide)
    const lines=fs.readFileSync(path.join(docs,guide),'utf8').split(/\r?\n/)
    for (const title of ['用户场景','入口与设置','权限与资源','数据与升级','验收场景']) {
      assert.ok(lines.includes('## '+title),guide+' missing '+title)
    }
  }
})

test('invalid, conflicting and implicitly activated candidates fail admission',()=>{
  assert.doesNotThrow(()=>buildCatalog([...plugins,example]))
  assert.doesNotThrow(()=>buildCatalog([...plugins,{...example,readingSources:['shell_notes']}]))
  for (const readingSources of [[],['video'],['manual','manual'],['not a source']]) {
    assert.throws(()=>buildCatalog([...plugins,{...example,readingSources}]))
  }
  for (const bad of [
    {id:undefined},{id:'constructor'},{schema:2},{description:''},{access:[]},{entry:'feed'},{category:'other'},{backgroudJobs:[]},
    {description:'鲸'.repeat(21)},{description:'拾贝\n换金币'},{help:undefined},{help:'  '},{help:example.description},
    {defaultEnabled:true},{test:'whale-life-test.mjs'},{panels:['account']},{actions:['diary']},{tools:['search_topic']},
    {routes:['new.json']},{runtime:async()=>({}),routes:['chat.json']},{taskPanel:'missing.js'},
    {assets:[{name:'chat.js',type:'application/javascript',file:'assets/example.js'}]},
    {operations:[{name:'watchVideo',action:'watch.bili',run(){}}]},
    {operations:[{name:'shellprobe_read',run(){}}]}, {onTick:{action:'widget',run(){}}},
    {commands:[]},{commands:[{...example.commands[0],name:'browse_feed'}]},
    {commands:[{...example.commands[0],audiences:['private','qq-member']}]},
    {commands:[{...example.commands[0],choices:[]}]},{commands:[{...example.commands[0],choices:['蓝色','蓝色']}]},
    {commands:[{...example.commands[0],presentation:'scorecard'}]},
    {commands:[{...example.commands[0],presentation:'collection',controls:{label:'行动',submit:'出发'}}]},
    {commands:[{...example.commands[0],choices:['拾贝'],presentation:'collection',controls:{layout:'tidepool-map',label:'行动',submit:'出发',history:'收获'}}]},
    {commands:[{...example.commands[0],snapshot:()=>({}),choices:['拾贝'],presentation:'collection',controls:{layout:'missing',label:'行动',submit:'出发',history:'收获'}}]},
    {fields:[{key:'mode',type:'select',label:'海岸',choices:['东岸'],default:'西岸'}]},
    {jobs:[{...example.jobs[0],enabledBy:'shore'}]},{jobs:[{...example.jobs[0],intervalMinutes:0}]},
  ]) assert.throws(()=>buildCatalog([...plugins,{...example,...bad}]),/插件/)
  for (const collision of [{...example,id:'bili'},example]) {
    assert.throws(()=>buildCatalog([...plugins,example,collision]),/插件/)
  }
})

test('new plugin can use scoped reading tags, submit a changed observation and withdraw its votes',async()=>{
  const dir=testDir()
  let activity
  try {
    const load=stageExample(dir.path)
    const [{profileStore},{activityStore},{whaleActions}]=await Promise.all(['whale-profile','social-activity','whale-actions'].map(load))
    const profile=profileStore(dir.path)
    activity=activityStore(dir.path)
    const actions=whaleActions(profile,()=>noon)
    const check=()=>actions.check('shellprobe.shellprobe_pick')
    const service=activity.interests.forPlugin('shellprobe',{profile,now:()=>noon,check,auto:true})
    assert.equal(activity.interests.forPlugin('pokedex',{profile,check}),undefined)
    const mark='潮位降下后露出了潮沟'
    const evidence={source:'shellprobe_tide',id:'a',title:'潮沟记录',marks:[mark],candidates:[
      {topic:'近岸潮沟',reason:'想继续观察潮位',markIndex:0,evidence:40,focus:26,reuse:17}]}
    await assert.rejects(service.record(evidence))
    toggle(profile,'shellprobe',true)
    await assert.rejects(service.record({...evidence,source:'video'}))
    await service.record(evidence);await service.record(evidence)
    assert.deepEqual(service.favorites(),[])
    await service.record({...evidence,id:'b'})
    assert.deepEqual(service.favorites().map(t=>[t.topic,t.count]),[['近岸潮沟',2]])
    assert.deepEqual(activity.interests.topics('bili',noon),[])
    activity.close()
    assert.equal(service.favorites()[0].count,2)
    await service.record({...evidence,id:'b',marks:['更正后没有潮沟记录'],candidates:[]})
    assert.deepEqual(service.favorites(),[])
    await service.forget('shellprobe_tide','a')
    assert.ok(service.catalog('近岸潮沟').includes('近岸潮沟'))
    assert.ok(!activity.interests.versions().has('shellprobe_tide/a'))
  } finally {activity?.close();dir.remove()}
})

test('a legacy SQLite profile retains independent platform controls, history and stale-run protection',async()=>{
  const dir=testDir()
  try {
    const db=new DatabaseSync(path.join(dir.path,'whale-social.sqlite'))
    const old=defaults()
    delete old.plugins
    delete old.roaming
    old.activity.roam=123
    old.persona.name='小圆'
    db.exec('CREATE TABLE profile (id INTEGER PRIMARY KEY,data TEXT NOT NULL)')
    db.prepare('INSERT INTO profile VALUES(1,?)').run(JSON.stringify(old))
    db.close()
    const store=profileStore(dir.path),other=profileStore(dir.path),actions=whaleActions(store,()=>noon)
    assert.ok(catalogView(store.read()).filter(p=>['private','qq','ledger','bili','tieba'].includes(p.id)).every(p=>p.enabled))
    assert.deepEqual(store.read().roaming,{bili:123,tieba:123})
    set(store,{action:'roaming',platform:'tieba',enabled:false})
    assert.deepEqual(other.read().roaming,{bili:123,tieba:0})
    store.recordRead('bili',{id:'BV1234567890',title:'潮汐'})
    const paused=Promise.withResolvers()
    const oldRun=actions.run('watch.bili',async check=>{await paused.promise;check()})
    toggle(other,'bili',false)
    assert.equal(actions.allowed('watch.bili'),false)
    assert.equal(actions.allowed('diary'),true)
    assert.equal(actions.allowed('browse.tieba'),true)
    assert.equal(other.recent()[0].title,'潮汐')
    assert.equal(other.read().persona.name,'小圆')
    const tools=availableTools(other.read(),'private')
    assert.ok(!names(tools).includes('browse_game_chart'))
    assert.ok(names(tools).includes('discuss_video'))
    assert.throws(()=>parseCalls([{function:{name:'search_topic',arguments:JSON.stringify({platform:'bili',query:'潮汐'})}}],tools))
    toggle(other,'bili',true)
    paused.resolve()
    await assert.rejects(oldRun,/已停止/)
    let signal
    const hold=Promise.withResolvers()
    const active=actions.run('watch.bili',()=>actionRequest(async(_,opts)=>{signal=opts.signal;await hold.promise;signal.throwIfAborted()})('mock'))
    toggle(store,'bili',false)
    assert.ok(signal.aborted)
    hold.resolve()
    await assert.rejects(active)
    toggle(store,'tieba',false)
    assert.ok(!names(availableTools(store.read(),'qq-owner')).includes('search_topic'))
    assert.deepEqual(availableTools(store.read(),'qq-member'),[])
    toggle(store,'private',false)
    assert.deepEqual(availableTools(store.read(),'private'),[])
    assert.equal(actions.allowed('chat'),false)
  } finally { dir.remove() }
})

// Stage the candidate in an isolated copy and exercise the same imports the DSH host uses.
// No runtime registry injection or production menu special case is needed.
test('admit an example game from registration through settings, retelling, scheduler, cancellation and restart',async()=>{
  const dir=testDir()
  let runner
  try {
    const load=stageExample(dir.path)
    const [{profileStore},{settingsHandler},{activityStore,activityRunner},{availableTools},{actionRequest}]=await Promise.all(
      ['whale-profile','whale-connections','social-activity','chat-tools','whale-actions'].map(load))
    const store=profileStore(dir.path),activity=activityStore(dir.path)
    const [{whaleActions},{readForConversation},{pluginOptions}]=await Promise.all(['whale-actions','conversation-reading','whale-plugins'].map(load))
    await checkExamples(example,[{command:'shellprobe_pick',input:'蓝',request:async()=>new Response('虎斑贝'),requests:1,expectedEvidence:'东岸 · 蓝 · 虎斑贝'}],
      {store,activity,actions:whaleActions(store,()=>noon),dispatch:readForConversation,options:pluginOptions})
    toggle(store,'shellprobe',false)
    let at=noon, hold
    const hits=[]
    const request=actionRequest(async(url,opts)=>{
      hits.push(url)
      if (url.includes('deepseek.com')) {
        assert.match(opts.body,/西岸 · 蓝 · 虎斑贝/)
        return Response.json({choices:[{message:{content:JSON.stringify({text:'主人，我在西岸捡到了虎斑贝。',cited:[]})}}]})
      }
      if (hold) {hold.started.resolve();await hold.end.promise;opts.signal.throwIfAborted()}
      return new Response('虎斑贝')
    })
    const handler=settingsHandler({store,activity,now:()=>at,request,readBody:async r=>JSON.stringify(r.input),resolveKey:async()=>'fixture'})
    async function invoke(input) {
      const result={writeHead(code){this.code=code},end(data){this.body=JSON.parse(data)}}
      await handler({method:input?'POST':'GET',url:'/?view=plugins',input},result)
      return result
    }
    const play=()=>invoke({action:'playPlugin',command:'shellprobe_pick',input:'蓝'})
    const update=async change=>{
      const res=await invoke({...change,revision:store.read().revision})
      assert.equal(res.code,200,JSON.stringify(res.body))
    }
    const card=() => invoke().then(r=>r.body.plugins.find(p=>p.id==='shellprobe'))
    assert.equal((await card()).category,'game')
    assert.equal((await card()).enabled,false)
    assert.equal((await play()).code,403)
    assert.deepEqual(hits,[])
    await update({action:'plugin',id:'shellprobe',enabled:true})
    for (const audience of ['private','qq-owner']) assert.ok(names(availableTools(store.read(),audience)).includes('shellprobe_pick'))
    assert.ok(!names(availableTools(store.read(),'qq-member')).includes('shellprobe_pick'))
    const option=(key,value)=>({action:'pluginOption',id:'shellprobe',key,value})
    for (const bad of [option('shore','北岸'),option('tides','true'),option('unknown',true)]) {
      assert.equal((await invoke({...bad,revision:store.read().revision})).code,400)
    }
    await update(option('shore','西岸'))
    assert.deepEqual((await play()).body,{text:'主人，我在西岸捡到了虎斑贝。',sources:[],mentions:[]})
    runner=activityRunner({profile:store,store:activity,adapters:{},now:()=>at,request})
    await runner.tick()
    assert.equal(hits.length,2)
    await update(option('tides',true))
    await Promise.all([runner.tick(),runner.tick()])
    assert.equal(hits.filter(h=>h.endsWith('/tide')).length,1)
    at=noon+12*3600000
    await runner.tick()
    assert.equal((await play()).code,409)
    assert.equal(hits.length,3)
    at=noon+24*3600000
    hold={started:Promise.withResolvers(),end:Promise.withResolvers()}
    const pending=play()
    await hold.started.promise
    await update({action:'plugin',id:'shellprobe',enabled:false})
    await update({action:'plugin',id:'shellprobe',enabled:true})
    hold.end.resolve()
    assert.notEqual((await pending).code,200)
    hold=undefined
    assert.equal(hits.length,4)
    await update({action:'plugin',id:'shellprobe',enabled:false})
    await runner.tick()
    assert.equal((await play()).code,403)
    assert.equal(hits.length,4)
    assert.deepEqual(profileStore(dir.path).read().plugins.shellprobe.options,{shore:'西岸',tides:true})
  } finally {runner?.stop();dir.remove()}
})

test('a third reading platform joins settings, tools, browsing, daily review and cleanup through its manifest alone',async()=>{
  const dir=testDir(),at=noon
  let activity,runner
  try {
    const load=stageExample(dir.path,'reef')
    const [{profileStore},{activityStore,activityRunner},{feedReader,socialHandler},{availableTools},{readForConversation},
      {catalogView},{dailyInterestReview,interestDetails},{readingJournal},{readingCleanup},{searchTopic}]=await Promise.all(
      ['whale-profile','social-activity','social','chat-tools','conversation-reading','whale-plugins','interest-learning','reading-journal','reading-cleanup','topic-search'].map(load))
    const profile=profileStore(dir.path)
    activity=activityStore(dir.path)
    const change=input=>profile.update({...input,revision:profile.read().revision})
    const modelPlatforms=audience=>availableTools(profile.read(),audience).find(t=>t.function.name==='browse_feed')?.function.parameters.properties.platform.enum
    assert.equal(catalogView(profile.read()).find(p=>p.id==='reef').feed.itemLabel,'观察记录')
    assert.ok(!modelPlatforms('private').includes('reef'))
    change({action:'plugin',id:'reef',enabled:true})
    assert.ok(modelPlatforms('qq-owner').includes('reef'))
    assert.equal(modelPlatforms('qq-member'),undefined)
    const note=id=>({id,title:'观察'+id,text:'海水慢慢退下，水洼里可以看到寄居蟹换壳，不同大小的螺壳旁边还有鱼留下的浅浅划痕。'.repeat(2)})
    const browse=feedReader(async url=>{
      assert.equal(url,'https://reef.example/feed')
      return Response.json({notes:[note('1'),note('2')]})
    },{profile,activity,now:()=>at,random:()=>0.8})
    const handler=socialHandler({profile,browse,readBody:req=>req.body,now:()=>at})
    const api=async(body)=>{
      const res={writeHead(code){this.code=code},end(raw){this.result=JSON.parse(raw)}}
      await handler({method:body?'POST':'GET',url:'/?platform=reef',body:JSON.stringify(body)},res)
      return res
    }
    const found=await readForConversation({name:'browse_feed',platform:'reef'},{finds:()=>[],browse,remember:()=>{},check(){}})
    assert.equal(found[0].url,'https://reef.example/notes/1')
    const ranked=await searchTopic('reef','潮池',{day:'2026-12-05',key:'mock',request:async(url,options)=>{
      const payload=JSON.parse(options.body)
      if (payload.query) {
        assert.match(payload.query,/site:reef\.example/)
        return Response.json({results:['other.example','reef.example'].map(host=>({title:'潮池',url:'https://'+host+'/notes/1',rerank_score:4}))})
      }
      return Response.json({choices:[{message:{content:'{"indices":[0]}'}}]})
    }})
    assert.deepEqual(ranked.map(r=>r.url),['https://reef.example/notes/1'])
    assert.equal((await api({action:'read',id:'2'})).code,200)
    // A manual selection uses wall-clock storage; move it to the fixture clock before the review.
    const db=new DatabaseSync(path.join(dir.path,'whale-social.sqlite'))
    try {db.prepare('UPDATE reading SET at=? WHERE platform=?').run(at,'reef')} finally {db.close()}
    change({action:'roaming',platform:'reef',enabled:true})
    runner=activityRunner({profile,store:activity,browse,adapters:{},now:()=>at})
    await runner.tick()
    assert.equal(activity.recentFinds('reef')[0].id,'1')
    const review=dailyInterestReview({profile,activity,now:()=>at,resolveKey:async()=>'mock',request:async(_url,options)=>{
      const readings=JSON.parse(JSON.parse(options.body).messages[1].content).readings
      assert.deepEqual(readings.map(row=>row.platform),['reef','reef'])
      const decisions=readings.map(({index})=>({index,tags:[{topic:'潮池生态',reason:'读到了换壳记录',markIndex:0,evidence:42,focus:24,reuse:16}]}))
      return Response.json({choices:[{message:{content:JSON.stringify({decisions})}}]})
    }})
    await review()
    assert.equal(interestDetails(profile,activity,'reef',at).topics[0].count,2)
    assert.deepEqual(interestDetails(profile,activity,'tieba',at).topics,[])
    assert.equal(readingJournal(profile,activity,'2026-12-05').items.filter(r=>r.platform==='reef').length,2)
    const cleanup=readingCleanup(dir.path)
    const listing=cleanup({action:'previewReadCleanup',day:'2026-12-05'})
    assert.ok(listing.rows.length)
    const selected=listing.rows.find(r=>r.platform==='reef')
    cleanup({action:'deleteReadCleanup',day:'2026-12-05',selected:[selected.key]})
    assert.deepEqual(interestDetails(profile,activity,'reef',at).topics,[])
    change({action:'plugin',id:'reef',enabled:false})
    assert.equal((await api()).code,403)
    assert.ok(!modelPlatforms('private').includes('reef'))
  } finally {runner?.stop();activity?.close();dir.remove()}
})

test('the core starts, stores a persona and serves settings with every plugin manifest absent',async()=>{
  const dir=testDir(),cleanups=[],routes=new Map()
  try {
    const load=stageExample(dir.path,null)
    assert.equal(fs.existsSync(path.join(dir.path,'lib/plugins')),false)
    const home=process.env.DSH_HOME
    process.env.DSH_HOME=dir.path
    let host
    try { ({default:host}=await load('index.js')) }
    finally { if (home===undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME=home }
    const ctx={inject(_keys,run){run(ctx)},effect(fn){cleanups.push(fn())},get(){},on(){},
      credentials:{resolve:async()=>null},webServer:{register(route){routes.set(route.path,route.handler)},tapIndex(){}}}
    host.apply(ctx)
    async function settings(query,body,endpoint='/dsh-whale/social-settings.json') {
      const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[])
      Object.assign(req,{url:endpoint+query,method:body?'POST':'GET',headers:{host:'localhost'}})
      const res={writeHead(status){this.status=status},end(value){this.data=JSON.parse(value)}}
      await routes.get(endpoint)(req,res)
      assert.equal(res.status,200,JSON.stringify(res.data))
      return res.data
    }
    const initial=await settings('?view=settings')
    assert.deepEqual(initial.plugins,[])
    assert.deepEqual(initial.connections.platforms,{})
    assert.equal(routes.has('/dsh-whale/chat.json'),false)
    assert.equal(routes.has('/dsh-whale/balance.json'),false)
    assert.equal(routes.has('/dsh-whale/tidepool-map.js'),false)
    await settings('',{revision:initial.profile.revision,action:'persona',name:'小海',voice:'自然'})
    assert.equal((await settings('?view=speaker')).name,'小海')
    const sound='/dsh-whale/usage-settings.json'
    await settings('',{taskEnd:{on:false}},sound)
    assert.equal((await settings('',undefined,sound)).settings.taskEnd.on,false)
    const tasks=await settings('?view=tasks')
    assert.deepEqual(tasks.pluginTasks,{})
    assert.ok(tasks.actions.some(a=>a.id==='signature'))
  } finally {
    for (const close of cleanups.reverse()) close?.()
    dir.remove()
  }
})
