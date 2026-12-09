import { catalog, defaultPlugins } from './plugin-catalog.mjs'

export const categories = { game:'游玩吧', chat:'聊天', utility:'实用工具' }
const validId = s => typeof s === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(s) && !Object.hasOwn(Object.prototype,s) && s !== 'prototype'
const nonempty = s => typeof s === 'string' && Boolean(s.trim())
const distinct = a => Array.isArray(a) && new Set(a).size === a.length
const knownFields=(value,keys)=>value && typeof value==='object' && Object.keys(value).every(k=>keys.includes(k))
const manifestFields=['schema','id','name','description','help','category','defaultEnabled','entry','panels','actions','tools','access','data','acceptance','test','fields','commands','jobs','readingSources','feed','actionRules','channel','renderer','runtime','assets','credentials','routes','widgetRoutes','operations','modelTools','taskPanel','taskHint','onTick','taskStatus','routing']
// Old settings clients call these operations by their published names.
const legacyOperations = {lifeBook:'bili',watchVideo:'bili',forgetVideoMemory:'bili',qqAccessInfo:'qq'}
const reservedTools = ['search_topic','browse_feed','today_readings','read_whale_diary','recall_video_memories','show_settings','show_help','qq_permissions_page','change_setting','suggest_setting']

export function validOption(field, value) {
  if (field?.type === 'boolean') return typeof value === 'boolean'
  return field?.type === 'select' && Array.isArray(field.choices) && field.choices.includes(value)
}

export function collectionHistory(rows) {
  if (!Array.isArray(rows) || rows.length>3 || rows.some(r=>!Number.isFinite(r?.at) || !Number.isFinite(new Date(r.at).getTime()) ||
      !nonempty(r.title) || !nonempty(r.detail))) throw Error('插件没有返回有效的收获记录')
  return rows.map(({at,title,detail})=>({at,title,detail}))
}

export function buildCatalog(list) {
  const ids=new Set(), names=new Set(), actions=new Set(['signature','interests','widget','diary','settings']), tools=new Set(reservedTools)
  const sources=new Set(), assetNames=new Set(), credentialNames=new Set(), operationNames=new Set()
  function claim(set, key) {
    if (set.has(key)) throw Error('插件注册冲突 '+key)
    set.add(key)
  }
  for (const p of list) {
    const fail = field => { throw Error('插件准入失败 '+(p?.id || '?')+' / '+field) }
    if (!knownFields(p,manifestFields) || p.schema !== 1 || !validId(p.id) || !Object.hasOwn(categories,p.category) || typeof p.defaultEnabled !== 'boolean') fail('manifest')
    for (const k of ['name','description','data','acceptance','test']) if (!nonempty(p[k])) fail(k)
    if (Array.from(p.description).length>20 || /[\r\n]/.test(p.description)) fail('卡片简介须为 20 字以内的单行文案')
    if (p.category==='game' || p.entry==='command' || p.help!==undefined) {
      if (!nonempty(p.help) || p.help.trim()===p.description.trim()) fail('help 须单独填写玩法或使用说明')
    }
    if (!/^[a-z0-9-]+-test\.mjs$/.test(p.test)) fail('test')
    claim(ids,p.id)
    claim(names,p.name)
    if (p.readingSources!==undefined) {
      if (!distinct(p.readingSources) || !p.readingSources.length || !p.readingSources.every(validId)) fail('readingSources')
      for (const source of p.readingSources) claim(sources,source)
    }
    for (const k of ['panels','actions','tools','access']) if (!distinct(p[k]) || !p[k].every(nonempty)) fail(k)
    if (!p.access.length) fail('access')
    if (p.defaultEnabled && !defaultPlugins.some(module=>module.id===p.id)) fail('defaultEnabled')
    if (!['command','feed','settings','chat','ledger'].includes(p.entry)) fail('entry')
    if (['chat','ledger'].includes(p.entry) && (!p.runtime || !p.panels.includes(p.entry==='chat'?'private':'ledger'))) fail('entry runtime')
    if (p.panels.some(key=>!['account','browsing','tasks','permissions','private','ledger'].includes(key))) fail('panels')
    if (p.entry==='command' && (p.panels.length || p.actions.length || p.tools.length)) fail('command entry')
    if (!defaultPlugins.some(module=>module.id===p.id) && p.test!==p.id.replaceAll('_','-')+'-plugin-test.mjs') fail('独立验收文件')
    if ((p.entry==='feed') !== Boolean(p.feed) || p.feed && p.category!=='game') fail('feed')
    if (p.feed) {
      const feed=p.feed
      if (!nonempty(feed.label) || !nonempty(feed.scope) || !nonempty(feed.itemLabel) ||
          ![feed.urls,feed.rows,feed.item,feed.link].every(fn=>typeof fn==='function') ||
          !Array.isArray(feed.hosts) || !feed.hosts.length || !feed.hosts.every(host=>/^[a-z0-9.-]+$/.test(host)) ||
          !(feed.path instanceof RegExp) || !p.actions.includes('browse.'+p.id)) fail('feed adapter')
      if (['handlesRoaming','dailyEvidence','read'].some(key=>feed[key]!==undefined && typeof feed[key]!=='function')) fail('feed hooks')
      if (feed.excerpts && (!knownFields(feed.excerpts,['manual','background']) ||
          ![feed.excerpts.manual,feed.excerpts.background].every(source=>p.readingSources?.includes(source)) ||
          feed.excerpts.manual===feed.excerpts.background)) fail('feed excerpt sources')
      if (feed.credential && (![feed.cookie,feed.identityUrl].every(nonempty) || typeof feed.identity!=='function' || typeof feed.loggedOut!=='function')) fail('feed account')
    }
    if (p.channel && (!nonempty(p.channel.label) || typeof p.channel.create!=='function' || !p.actions.includes('reply.'+p.id))) fail('channel')
    if (p.operations!==undefined) {
      if (!Array.isArray(p.operations)) fail('operations')
      for (const op of p.operations) {
        if (!knownFields(op,['name','action','access','run']) || !(legacyOperations[op.name]===p.id || (validId(op.name) && op.name.startsWith(p.id+'_'))) ||
            typeof op.run!=='function' || !(p.actions.includes(op.action) && op.access===undefined || op.access==='archive' && op.action===undefined)) fail('settings operation')
        claim(operationNames,op.name)
      }
    }
    if (p.taskPanel && (!p.panels.includes('tasks') || !p.assets?.some(a=>a.name===p.taskPanel && a.type.startsWith('application/javascript')))) fail('taskPanel')
    if (p.routing!==undefined && !nonempty(p.routing)) fail('routing')
    if (p.taskHint!==undefined && !nonempty(p.taskHint)) fail('taskHint')
    if (p.onTick!==undefined && (!p.actions.includes(p.onTick?.action) || typeof p.onTick?.run!=='function')) fail('onTick')
    if (p.taskStatus!==undefined && typeof p.taskStatus!=='function') fail('taskStatus')
    if (p.runtime!==undefined && typeof p.runtime!=='function') fail('runtime')
    if (p.assets!==undefined && (!Array.isArray(p.assets) || p.assets.some(asset=>
      !/^[a-z][a-z0-9-]*\.(js|svg|webp)$/.test(asset.name) || !nonempty(asset.type) ||
      (typeof asset.file!=='function' && !/^(assets|lib)\/[\w./-]+$/.test(asset.file)) ||
      (typeof asset.file==='string' && asset.file.split('/').includes('..'))))) fail('assets')
    for (const asset of p.assets ?? []) claim(assetNames,asset.name)
    for (const routes of [p.routes,p.widgetRoutes]) {
      if (routes!==undefined && (!p.runtime || !distinct(routes) || !routes.every(name=>/^[a-z][a-z0-9-]*\.json$/.test(name)))) fail('routes')
      for (const route of routes ?? []) claim(assetNames,route)
    }
    if (p.credentials!==undefined && (!Array.isArray(p.credentials) || p.credentials.some(c=>
      !/^DSHW_[A-Z0-9_]+$/.test(c.key) || !nonempty(c.label) || !(c.pattern instanceof RegExp)))) fail('credentials')
    for (const field of p.credentials ?? []) claim(credentialNames,field.key)
    if (p.renderer && !p.assets?.some(asset=>asset.name===p.renderer && asset.type.startsWith('application/javascript'))) fail('renderer asset')
    if (p.renderer && (!/^[a-z][a-z0-9-]*\.js$/.test(p.renderer) || p.entry!=='command')) fail('renderer')
    if (p.actions.length && (!Array.isArray(p.actionRules) || p.actionRules.length!==p.actions.length ||
        p.actionRules.some((action,i)=>action.id!==p.actions[i] || !nonempty(action.label) || !nonempty(action.group) ||
          !Array.isArray(action.rules) || action.rules.some(rule=>!nonempty(rule.label) || (rule.test!==undefined && typeof rule.test!=='function'))))) fail('actionRules')
    for (const a of p.actions) claim(actions,a)
    if (p.tools.length || p.modelTools) {
      if (!Array.isArray(p.modelTools) || p.modelTools.length!==p.tools.length || p.modelTools.some((t,i)=>
        t.schema?.function?.name!==p.tools[i] || typeof t.action!=='function' || typeof t.read!=='function' ||
        !distinct(t.audiences) || !t.audiences.includes('private') || t.audiences.some(a=>!['private','qq-owner'].includes(a)))) fail('modelTools')
    }
    for (const t of p.tools) claim(tools,t)
    const fields=new Map()
    if (!Array.isArray(p.fields ?? [])) fail('fields')
    for (const f of p.fields ?? []) {
      if (!knownFields(f,['key','label','type','choices','default']) || !validId(f.key) || fields.has(f.key) || !nonempty(f.label) || !validOption(f,f.default)) fail('field')
      if (f.type==='select' && (!distinct(f.choices) || f.choices.length>20 || !f.choices.every(v=>nonempty(v) && v.length<=64))) fail('choices')
      fields.set(f.key,f)
    }
    if (!Array.isArray(p.commands ?? []) || (p.entry==='command' && !p.commands?.length)) fail('commands')
    for (const cmd of p.commands ?? []) {
      if (!knownFields(cmd,['name','description','audiences','choices','presentation','controls','run','snapshot','narration','arrive','saveNarration']) || (cmd.snapshot!==undefined && (cmd.presentation!=='collection' || typeof cmd.snapshot!=='function')) || !validId(cmd.name) || !cmd.name.startsWith(p.id+'_') || !nonempty(cmd.description) || typeof cmd.run!=='function' ||
          !distinct(cmd.audiences) || !cmd.audiences.includes('private') || cmd.audiences.some(a=>!['private','qq-owner'].includes(a))) fail('command')
      if (cmd.narration !== undefined && (cmd.presentation !== 'collection' || !nonempty(cmd.narration))) fail('collection narration')
      if (cmd.saveNarration!==undefined && (!cmd.narration || typeof cmd.snapshot!=='function' || typeof cmd.saveNarration!=='function')) fail('collection journal')
      if (cmd.arrive!==undefined && (!p.renderer || !cmd.controls?.layout || typeof cmd.arrive!=='function')) fail('map arrival')
      claim(tools,cmd.name)
      if (cmd.presentation!==undefined && !['scorecard','collection'].includes(cmd.presentation)) fail('command presentation')
      if (cmd.presentation==='collection' && (!cmd.choices?.length || !knownFields(cmd.controls,['label','submit','history','layout']) ||
          (cmd.controls.layout!==undefined && (!p.renderer || cmd.controls.layout+'.js'!==p.renderer || typeof cmd.snapshot!=='function')) ||
          !['label','submit','history'].every(k=>nonempty(cmd.controls[k])))) fail('collection controls')
      if (cmd.presentation==='scorecard' && (!knownFields(cmd.controls,['label','placeholder','submit']) || !['label','placeholder','submit'].every(k=>nonempty(cmd.controls[k])))) fail('scorecard controls')
      if (cmd.choices!==undefined && (!distinct(cmd.choices) || !cmd.choices.length || cmd.choices.length>20 || !cmd.choices.every(v=>nonempty(v) && v.length<=64))) fail('command choices')
      claim(actions,p.id+'.'+cmd.name)
    }
    if (!Array.isArray(p.jobs ?? [])) fail('jobs')
    for (const job of p.jobs ?? []) {
      const flag=fields.get(job?.enabledBy)
      if (!knownFields(job,['id','label','enabledBy','intervalMinutes','run']) || !validId(job.id) || !nonempty(job.label) || typeof job.run!=='function' || !Number.isInteger(job.intervalMinutes) ||
          job.intervalMinutes<1 || job.intervalMinutes>10080 || flag?.type!=='boolean' || flag.default!==false) fail('job')
      claim(actions,p.id+'.job.'+job.id)
    }
  }
  return list
}

export const plugins=buildCatalog(catalog)
export const feeds=Object.fromEntries(plugins.filter(p=>p.feed).sort((a,b)=>(a.feed.order ?? 100)-(b.feed.order ?? 100)).map(p=>[p.id,p.feed]))
export const settingsOperations=new Map(plugins.flatMap(p=>(p.operations || []).map(op=>[op.name,op])))
export const registeredTools=new Map(plugins.flatMap(p=>(p.modelTools || []).map(t=>[t.schema.function.name,t])))
export const channels=plugins.filter(p=>p.channel)
export const pluginById=new Map(plugins.map(p=>[p.id,p]))
export const readingOwner=new Map(plugins.flatMap(p=>(p.readingSources || []).map(source=>[source,p.id])))
export const pluginCommands=new Map(plugins.flatMap(p=>(p.commands ?? []).map(cmd=>[cmd.name,{...cmd,id:p.id,action:p.id+'.'+cmd.name}])))
export const pluginJobs=plugins.flatMap(p=>(p.jobs ?? []).map(job=>({...job,owner:p.id,action:p.id+'.job.'+job.id})))
export const ownsAction=new Map(plugins.flatMap(p=>p.actions.map(a=>[a,p.id])).concat([...pluginCommands.values()].map(c=>[c.action,c.id]),pluginJobs.map(j=>[j.action,j.owner])))
export const ownsTool=new Map(plugins.flatMap(p=>p.tools.map(t=>[t,p.id])).concat([...pluginCommands.values()].map(c=>[c.name,c.id])))
export const enabled=(state,id)=>state.plugins?.[id]?.enabled ?? pluginById.get(id)?.defaultEnabled ?? false
export const generation=(state,id)=>state.plugins?.[id]?.generation || 0
export const roamSince=(state,id)=>state.roaming?.[id] ?? state.activity.roam
export function pluginOptions(state,id) {
  return Object.fromEntries((pluginById.get(id)?.fields ?? []).map(f=>[f.key,state.plugins?.[id]?.options?.[f.key] ?? f.default]))
}
export function catalogView(state) {
  return plugins.map(({id,name,category,description,help,entry,panels,access,data,commands,fields,renderer,taskHint,taskPanel,feed,channel,credentials})=>({
    id,name,category,renderer,taskHint,taskPanel,channel:channel && {label:channel.label,accountTitle:channel.accountTitle,accountHelp:channel.accountHelp},credentialFields:credentials?.map(c=>c.key),feed:feed && {label:feed.label,itemLabel:feed.itemLabel,topicSuffix:feed.topicSuffix,watch:feed.watch},categoryLabel:categories[category],description,help,entry,panels,access,data,enabled:enabled(state,id),command:commands?.[0]?.name,
    fields:fields ?? [],options:pluginOptions(state,id),choices:commands?.[0]?.choices,presentation:commands?.[0]?.presentation,controls:commands?.[0]?.controls
  }))
}
