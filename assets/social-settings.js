import { mountJournal, mountTasks, recentTaskRows } from './whale-activity.js'
import { mountPersonality, readingProgress } from '/dsh-whale/whale-personality.js'
import { button, el, gameHelp, loadWhaleTheme, readingTagPicker,displayReadingTags,rememberInput, sleepNotice, whaleDialog, watchSnapshots } from '/dsh-whale/social-ui.js'

const settingsDialogs = new WeakMap()
const pendingWrites = new Set()
const oldTabs = new Map([['后台与聊天','后台任务'],['观影手账','浏览手账']])
const tabName = name => oldTabs.get(name) || name
const settingsUrl = '/dsh-whale/social-settings.json'
const verificationTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
function verificationText(result) {
  if (!result) return '正在读取账号状态…'
  if (result.status==='invalid') return '平台未确认登录 · '+verificationTime.format(result.checkedAt)+'（北京时间）'
  const parts=[]
  if (result.status==='unavailable') parts.push('最近一次未能核实登录状态')
  if (result.identity) {
    parts.push('上次验证通过',result.identity.nickname,result.identity.uid && 'UID '+result.identity.uid,
      verificationTime.format(result.verifiedAt)+'（北京时间）')
  }
  return parts.filter(Boolean).join(' · ')
}

export async function settingsRequest(url, body, signal) {
  const options = { signal, cache: 'no-store' }
  if (body) Object.assign(options, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const res = await fetch(url, options)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(data.error || (res.status === 403 ? '请从有管理权限的 DSH 入口打开' : '请求失败（' + res.status + '）'))
    error.status = res.status
    if (res.status===409 && typeof data.rest?.name==='string') error.rest=data.rest
    throw error
  }
  return data
}

export function mountSettings(root, initialTab = '插件设置', journalDay, journalVideo) {
  loadWhaleTheme()
  const lifetime = new AbortController()
  let current = tabName(initialTab)
  let state
  let taskView, journalView
  let interestLines
  let settingsChanged = false
  let personaView
  let pageLifetime
  let signatureRevision = 0
  root.classList.add('whale-settings')
  const nav = el(root, 'nav')
  nav.className='sw-page-nav'
  nav.setAttribute('aria-label', '小鲸鱼设置分类')
  const status = el(root, 'div')
  status.setAttribute('role', 'status')
  const page = el(root, 'div')
  page.className='sw-page-body'
  function control(parent, label, run) {
    const btn = el(parent, 'button', label)
    btn.type = 'button'
    btn.onclick = async () => {
      btn.disabled = true
      status.textContent = ''
      try { await run() } catch (err) {
        if (!lifetime.signal.aborted) status.textContent = err.message
      } finally { btn.disabled = btn.getAttribute('aria-disabled')==='true' }
    }
    return btn
  }
  function field(parent, label, value, max, type = 'text') {
    const wrapper = el(parent, 'label', label)
    const input = el(wrapper, type === 'textarea' ? 'textarea' : 'input')
    if (type !== 'textarea') input.type = type
    input.value = value
    input.maxLength = max
    return input
  }
  const call = body => settingsRequest(body ? settingsUrl : settingsUrl+'?view=settings', body, lifetime.signal)
  // Closing the dialog cancels its reads. A save the owner already submitted finishes.
  async function write(body) {
    const operation = settingsRequest(settingsUrl, body)
    pendingWrites.add(operation)
    try { return await operation } finally { pendingWrites.delete(operation) }
  }
  function showSignature(text) {
    if (!state) return
    state.signature = text
    personaView?.setSignature(text)
  }
  document.addEventListener('dsh-whale:signature', event => {
    signatureRevision++
    showSignature(event.detail)
  }, {signal:lifetime.signal})
  document.addEventListener('dsh-whale:chat-settings-saved', async () => {
    settingsChanged = true
    const update = taskView || personaView
    if (!update) return
    try {
      const { profile } = await call()
      if (update !== (taskView || personaView) || lifetime.signal.aborted || profile.revision < state.profile.revision) return
      if (update === personaView) return personaView.syncProfile(profile)
      state.profile = profile
      taskView.sync()
      await taskView.refresh()
    } catch (err) { if (!lifetime.signal.aborted) status.textContent = err.message }
  }, { signal: lifetime.signal })
  async function save(change) {
    const result = await write({ ...change, revision: state.profile.revision })
    state.profile = result.profile
    if (change.action==='chatSleep') document.dispatchEvent(new Event('dsh-whale:presence-changed'))
    if (change.action === 'persona' || change.action === 'personaDocument') {
      document.dispatchEvent(new CustomEvent('dsh-whale:speaker', {
        detail: { name: result.profile.persona.name, revision: result.profile.revision },
      }))
    }
    status.textContent = '已保存'
  }
  function section(name, parent = page) {
    const group = el(parent, 'section')
    el(group, 'h4', name)
    return group
  }
  function accounts(only) {
    const model = state.connections.model
    if (!only || only==='model') {
      const ds = section(model.label + ' API')
      el(ds, 'span', model.configured ? '已配置 Key' : '请在 DSH 模型设置中配置 Key')
      const billing = el(ds, 'a', 'API 充值 ↗')
      billing.href = model.billingUrl
      billing.target = '_blank'
      billing.rel = 'noopener noreferrer'
    }
    for (const [id, account] of Object.entries(state.connections.platforms)) {
      if (!account.credentialName || (only && only!==id)) continue
      const group = section(account.label + '云端账号')
      const line=el(group,'span')
      let generation=0
      async function loadStatus() {
        const ticket=++generation
        try {
          const result=await call({action:'accountStatus',platform:id})
          if (!group.isConnected || ticket!==generation) return
          account.verification=result.verification
          account.configured=result.configured
          showAccount()
        } catch(err) { if (group.isConnected && ticket===generation) line.textContent=err.message }
      }
      el(group, 'small', '后台接话使用这里绑定的账号。打开原页手动发送时，使用浏览器当前登录的账号。')
      const input = field(group, account.credentialName + ' 值', '', 4096, 'password')
      input.autocomplete = 'off'
      async function connect(action) {
        if (action === 'bind' && !input.value.trim()) throw new Error('请先填写 ' + account.credentialName)
        ++generation
        for (const btn of buttons) btn.disabled=true
        try {
          const result=await write({action,platform:id,value:action==='bind'?input.value.trim():undefined})
          if (!group.isConnected) return
          account.verification=result.verification
          account.configured=result.configured
          if (action!=='verify') input.value=''
          showAccount()
        } catch(err) { if (group.isConnected && account.configured) await loadStatus(); throw err }
        finally { for (const btn of buttons) btn.disabled=false }
      }
      const buttons=['bind','verify','unlink'].map((action,i)=>control(group,['验证并绑定','验证登录','解绑'][i],()=>connect(action)))
      function showAccount() {
        line.textContent=account.configured?verificationText(account.verification):'未绑定 · 可浏览公开内容'
        buttons[0].textContent=account.configured?'验证并更换':'验证并绑定'
        buttons[1].hidden=buttons[2].hidden=!account.configured
      }
      showAccount()
      if (account.configured) loadStatus()
      for (const key of state.plugins.find(p=>p.id===id)?.credentialFields || []) credentialField(group,key)
    }
    for (const plugin of state.plugins.filter(p=>!p.feed && p.credentialFields?.length && (!only || only===p.id))) {
      const group=section(plugin.channel?.accountTitle || plugin.name)
      if (plugin.channel?.accountHelp) el(group,'small',plugin.channel.accountHelp)
      const connection=state.channelStatus?.[plugin.id]
      if (connection) el(group,'small',connection)
      for (const key of plugin.credentialFields) credentialField(group,key)
    }
  }
  function personality() {
    personaView = mountPersonality(page, { el, section, field, control, call, write, save, state, status,
      openJournal: () => navigate('浏览手账'),
      preview: async () => {
        status.textContent = '正在生成示例…'
        const data = await settingsRequest('/dsh-whale/social.json?platform=bili', { action: 'preview' }, lifetime.signal)
        status.textContent = '纸飞机比赛 · 示例评论\n' + data.text
      },
    })
  }
  function browsing(only) {
    interestLines=new Map()
    for (const [id, info] of Object.entries(state.connections.platforms)) {
      if (only && only!==id) continue
      let prefs = state.profile.platforms[id]
      const group = section(info.label)
      const tags=readingTagPicker(group,{id,label:info.label,value:prefs.interests,catalog:state.tagCatalog,status})
      const learned = state.learned?.[id] || []
      const likes=el(group,'div')
      likes.className='sw-reading-tags'
      displayReadingTags(likes,learned)
      const details=el(group,'details')
      details.className='sw-interest-detail'
      const line=el(details,'summary',interestText(learned))
      const evidence=el(details,'div')
      let snapshot,ticket=0
      async function refreshEvidence(change) {
        const seq=++ticket
        const data=change?await write({action:'interestVisibility',platform:id,...change}):await call({action:'interestDetails',platform:id})
        if (seq!==ticket || !details.isConnected) return
        tags.update(data.catalog)
        line.textContent=data.topics.length?'查看阅读依据':interestText([],data.progress)
        const next=JSON.stringify(data)
        if (snapshot===next) return
        snapshot=next
        displayReadingTags(likes,data.topics.map(t=>t.topic))
        evidence.replaceChildren()
        readingProgress(el,evidence,id,data,state.connections.model.configured)
        if (!data.topics.length) el(evidence,'small','同一主题在 14 天内有两部不同作品支持，且至少一部由鲸鱼自主选读，就会进入「最近喜欢」。')
        for (const t of data.topics) {
          const row=el(evidence,'article')
          el(row,'strong',t.topic)
          el(row,'p',t.reason)
          el(row,'small',t.count+' 条阅读依据 · 最近自己挑选于 '+verificationTime.format(t.lastAutoAt)+'（北京时间）')
          for (const s of t.sources) {
            const p=el(row,'p'),url=s.url
            const label=(s.auto?'自己挑的 · ':'读过 · ')+s.title
            if (!url) p.textContent=label
            else { const a=el(p,'a',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer' }
          }
          control(row,'设为优先标签',()=>{
            if (tags.select(t.topic)) status.textContent='已选中，保存本平台偏好后生效。'
          })
          control(row,'忽略这项兴趣',()=>refreshEvidence({topic:t.topic,hidden:true}))
        }
        for (const topic of data.hidden) control(evidence,'恢复「'+topic+'」',()=>refreshEvidence({topic,hidden:false}))
      }
      interestLines.set(id,refreshEvidence)
      refreshEvidence().catch(err=>{if(details.isConnected) status.textContent=err.message})
      const wrap = el(group, 'label')
      const drafts = el(wrap, 'input')
      drafts.type = 'checkbox'
      drafts.checked = prefs.drafts
      wrap.append(' 允许生成和编辑' + info.scope + '草稿；关闭后也会暂停本平台的自动接话')
      const allowDrafts=rememberInput(id+'/drafts',drafts)
      control(group, '保存' + info.label + '偏好', async () => {
        const submitted=tags.read()
        const latest=state.profile.platforms[id]
        if (latest.interests!==prefs.interests || latest.drafts!==prefs.drafts) throw Error('本平台偏好已从其他入口修改，请重新打开设置核对。')
        await save({action:'platform',platform:id,interests:submitted,drafts:drafts.checked})
        const saved=state.profile.platforms[id]
        prefs=saved
        tags.saved(saved.interests)
        state.tagCatalog=[...new Set([...state.tagCatalog,...(state.profile.readingTags || [])])]
        for (const update of interestLines?.values() || []) update().catch(()=>{})
        allowDrafts.saved(saved.drafts)
        taskView?.sync()
      })
    }
  }
  function interestText(words=[],progress) {
    if (words.length) return '最近喜欢 · '+words.join('、')
    if (progress?.pending) return '最近喜欢 · '+progress.pending+' 条材料待整理'
    if (progress?.read) return '最近喜欢 · 近两周已读 '+progress.read+' 条，继续积累中'
    return '最近喜欢 · 正在积累阅读依据'
  }
  function credentialField(group,name) {
    const item = state.connections.chat[name]
    const isAppId=name==='DSHW_QQ_APP_ID'
    const input = field(group,item.label,'',isAppId?32:256,isAppId?'text':'password')
    input.autocomplete = 'off'
    const badge=el(input.parentElement,'small')
    let appDraft
    async function commit(value) {
      saveButton.disabled=clearButton.disabled=true
      try {
        const result=await write({action:'chatCredential',field:name,value})
        item.configured=result.configured
        if (value===null || input.value.trim()===value) input.value=isAppId && value!==null?value:''
        if (isAppId) appDraft?.saved(value || '')
        sync()
        status.textContent=item.configured?'已保存 '+item.label:'已清除 '+item.label
      } finally { saveButton.disabled=clearButton.disabled=false }
    }
    const saveButton=control(group,'保存 '+item.label,()=>commit(input.value.trim()))
    const clearButton=control(group,'清除 '+item.label,()=>commit(null))
    function sync() {
      badge.textContent=item.configured?'已保存':'未配置'
      clearButton.hidden=!item.configured
    }
    sync()
    if (isAppId) {
      if (!item.configured) appDraft=rememberInput('qq/appIdSetting',input)
      else {
        // Only the administrator can read the identifier. The public snapshot
        // and all secret fields expose presence flags alone.
        input.readOnly=true
        saveButton.disabled=clearButton.disabled=true
        call({action:'qqAppId'}).then(({appId})=>{
          if (!input.isConnected) return
          input.value=appId
          appDraft=rememberInput('qq/appIdSetting',input)
        }).catch(err=>{if (input.isConnected) status.textContent=err.message})
          .finally(()=>{input.readOnly=saveButton.disabled=clearButton.disabled=false})
      }
    }
  }
  async function qqPermissions() {
    const editor = section('QQ 群权限')
    el(editor, 'small', '全体群成员默认可对话。只有本群的鲸鱼主人可以逛贴吧、刷 B 站和查看本群浏览记录。')
    const data = await call({ action: 'qqAccessInfo' })
    if (!editor.isConnected || lifetime.signal.aborted) return
    const { roles, defaultRole } = data
    const appId = field(editor, '机器人 AppID', '', 32)
    const group = field(editor, '群 OpenID', '', 128)
    const member = field(editor, '成员 OpenID', '', 128)
    const role = el(el(editor, 'label', '成员权限 '), 'select')
    for (const [value, name] of Object.entries(roles)) el(role, 'option', name).value = value
    role.value = defaultRole
    const selection=()=>({appId:appId.value,group:group.value,member:member.value})
    const scopeFields=[appId,group,member]
    for (const [i,node] of scopeFields.entries()) rememberInput('qq/'+['app','group','member'][i],node,{selection:true})
    role.value=memberRole(selection())
    const permission=rememberInput('qq/permission',role,{
      base:'',
      read:()=>{
        const scope=selection()
        const granted=memberRole(scope)
        return role.value===granted?'':JSON.stringify({...scope,granted,role:role.value,revision:data.revision})
      },
      apply:value=>{
        const prior=JSON.parse(value)
        const scope=selection()
        if (prior?.revision===data.revision && Object.keys(scope).every(k=>prior[k]===scope[k]) && prior.granted===memberRole(scope) && Object.hasOwn(roles,prior.role)) role.value=prior.role
      },
    })
    for (const node of scopeFields) node.addEventListener('input',()=>{role.value=memberRole(selection());permission.capture()})
    control(editor, '保存成员权限', async () => {
      const submitted={...selection(),role:role.value}
      await write({action:'qqGrant',revision:data.revision,appId:submitted.appId.trim(),group:submitted.group.trim(),member:submitted.member.trim(),role:submitted.role})
      if (JSON.stringify({...selection(),role:role.value})===JSON.stringify(submitted)) permission.clear()
      if (editor.isConnected) await reload()
    })
    function memberRole(row) {
      return data.grants.find(entry => entry.appId === row.appId && entry.group === row.group && entry.member === row.member)?.role || defaultRole
    }
    function selectMember(row) {
      appId.value = row.appId
      group.value = row.group
      member.value = row.member
      role.value = memberRole(row)
      for (const node of scopeFields) node.dispatchEvent(new Event('change'))
      permission.capture()
      role.focus()
    }
    const grants = section('已设置权限的成员')
    const recent = section('最近 24 小时 @ 过鲸鱼的成员')
    for (const [parent, rows] of [[grants, data.grants], [recent, data.registrations]]) {
      if (!rows.length) el(parent, 'small', '暂无记录')
      for (const row of rows) {
        const line = el(parent, 'div')
        el(line, 'span', [row.label, roles[row.role || memberRole(row)], row.at && new Date(row.at).toLocaleTimeString(), '机器人 ' + row.appId, '群 ' + row.group, '成员 ' + row.member].filter(Boolean).join(' · '))
        control(line, '选取成员', () => selectMember(row))
      }
    }
  }
  const shared = {el,section,control,field,call,save,status}
  function background(only) {
    taskView = mountTasks({...shared,state,only,
      callStatus:day=>settingsRequest(settingsUrl+'?view=tasks&day='+encodeURIComponent(day),undefined,lifetime.signal)})
    refreshView(taskView)
  }
  function journal() {
    journalView = mountJournal({...shared,plugins:state.plugins,initialDay:journalDay,initialVideo:journalVideo,rememberDay:day=>{journalDay=day}})
    journalVideo = undefined
    refreshView(journalView)
  }
  async function refreshView(view) {
    try { await view.refresh() }
    catch (err) {
      if (!lifetime.signal.aborted && (view===taskView || view===journalView)) status.textContent=err.message
    }
  }
  function widgetPage(id) {
    if (id==='ledger' && !state.plugins.some(p=>p.id==='ledger' && p.enabled)) {
      control(page,'打开记账插件设置',()=>navigate('plugin:ledger'))
      return
    }
    const host=el(page,'div')
    host.className='sw-widget-page'
    host.dataset.whaleControlHost=id
    const signal=pageLifetime.signal
    function mount() {
      host.replaceChildren()
      const bridge=new CustomEvent('dsh-whale:mount-controls',{detail:{id,host,signal},cancelable:true})
      if (document.dispatchEvent(bridge)) el(host,'p','正在等待挂件控件加载…')
    }
    document.addEventListener('dsh-whale:controls-ready',mount,{signal,once:true})
    mount()
  }
  function card(parent,label,run,detail) {
    const btn=control(parent,label,run)
    btn.className='sw-entry'
    btn.setAttribute('aria-label',label)
    if (detail) el(btn,'small',detail)
    return btn
  }
  function group(name) {
    const grid=el(section(name),'div')
    grid.className='sw-plugin-grid'
    return grid
  }
  function hub() {
    const mine=group('我的鲸鱼')
    card(mine,'鲸鱼人设与记忆',()=>navigate('人格与记忆'))
    card(mine,'睡眠作息',()=>navigate('全局作息'))
    card(mine,'挂件外观与音效',()=>navigate('挂件外观与音效'))
    card(mine,'模型与充值',()=>navigate('模型与充值'))
    for (const [key,label] of new Map(state.plugins.map(p=>[p.category,p.categoryLabel]))) {
      const grid=group(label)
      for (const plugin of state.plugins.filter(p=>p.category===key)) {
        card(grid,plugin.name,()=>navigate('plugin:'+plugin.id),plugin.enabled?'已启用':'已关闭')
      }
    }
    const history=group('手账与动态')
    card(history,'浏览手账',()=>navigate('浏览手账'))
    card(history,'行动与运行记录',()=>navigate('行动与运行记录'))
    card(history,'版本与自检',()=>navigate('版本与自检'))
    control(history,'暂停全部自动回复',()=>save({action:'pauseReplies'}))
  }
  function activityOverview() {
    const panel=section('行动与运行记录')
    const rules=el(panel,'div'),log=el(section('最近运行'),'div')
    const names=Object.fromEntries(state.plugins.map(p=>[p.id,p.feed?.label || p.channel?.label || p.name]))
    let revision=0
    taskView={sync(){},async refresh(){
      const ticket=++revision
      const data=await settingsRequest(settingsUrl+'?view=tasks',undefined,lifetime.signal)
      if (!panel.isConnected || ticket!==revision) return
      rules.replaceChildren()
      const labels=new Map()
      for (const action of data.actions) {
        labels.set(action.id,action.group+' · '+action.label)
        el(rules,'p',labels.get(action.id)+' · '+(action.blocked || '可以行动'))
      }
      log.replaceChildren()
      const rows=recentTaskRows(data)
      for (const r of rows) el(log,'p',verificationTime.format(r.at)+' · '+(names[r.id]?names[r.id]+' '+r.label:labels.get(r.id) || r.id)+' · '+r.status)
      if (!rows.length) el(log,'small','暂无运行记录。')
    }}
    refreshView(taskView)
  }
  function pluginPage(plugin) {
    const info=section(plugin.name)
    el(info,'p',plugin.description)
    const toggle=control(info,plugin.enabled?'关闭插件':'启用插件',async()=>{
      await save({action:'plugin',id:plugin.id,enabled:!plugin.enabled})
      plugin.enabled=state.profile.plugins[plugin.id].enabled
      document.dispatchEvent(new CustomEvent('dsh-whale:plugins',{detail:state.plugins}))
      render()
    })
    toggle.setAttribute('aria-pressed',String(plugin.enabled))
    if (!plugin.enabled) {el(info,'small','已关闭。已有设置和历史可在重新启用后继续使用。');return}
    for (const field of plugin.fields) {
      const label=el(info,'label',field.label)
      const choice=el(label,field.type==='boolean'?'input':'select')
      const value=state.profile.plugins[plugin.id]?.options?.[field.key] ?? field.default
      if (field.type==='boolean') {choice.type='checkbox';choice.checked=value}
      else {
        for (const item of field.choices) el(choice,'option',item).value=item
        choice.value=value
      }
      choice.onchange=async()=>{
        choice.disabled=true
        try {await save({action:'pluginOption',id:plugin.id,key:field.key,value:field.type==='boolean'?choice.checked:choice.value})}
        catch (err) {render();status.textContent=err.message}
        finally {choice.disabled=false}
      }
    }
    const parts={
      account:()=>accounts(plugin.id), browsing:()=>browsing(plugin.id), tasks:()=>background(plugin.id),
      permissions:()=>qqPermissions().catch(err=>{if(info.isConnected) status.textContent=err.message}),
      private:()=>control(info,'打开私聊',()=>chatButton.click()),
      ledger:()=>control(info,'打开用量与预算',()=>navigate('用量与预算'))
    }
    for (const panel of plugin.panels) parts[panel]()
    if (plugin.command) control(info,plugin.category==='game'?'开始游玩':'打开',()=>openPlugin(plugin))
  }
  async function diagnostics() {
    const { signal } = pageLifetime
    const header = section('社牛鲸鱼')
    const note = el(header, 'small', '正在检查本地安装…')
    note.setAttribute('role', 'status')
    let report
    try {
      report = await settingsRequest('/dsh-whale/about.json', null, signal)
      if (!report.project || !Array.isArray(report.groups)) throw Error('宿主尚未提供新版自检，请重启 DSH 后刷新页面')
    } catch (err) {
      if (!signal.aborted) {
        note.textContent = err.message
        control(header, '重试自检', render)
      }
      return
    }
    if (signal.aborted) return
    const { project, groups } = report
    header.querySelector('h4').textContent = project.name + ' · v' + project.version
    const errors = groups.flatMap(g => g.rows).filter(r => r.status === 'error').length
    note.textContent = errors ? '有 ' + errors + ' 项需要检查，详见下方。' : '本地自检通过'
    for (const [label, url] of [['项目仓库', project.repository], ['提交记录', project.history]]) {
      const link = el(header, 'a', label)
      link.href = url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
    }
    const updates = section('分支更新')
    const updateLine = el(updates, 'small', '更新来源 · ' + project.branch)
    updateLine.setAttribute('role', 'status')
    control(updates, '检查更新', async () => {
      updateLine.textContent = '正在核对 GitHub 分支…'
      try {
        const result = await settingsRequest('/dsh-whale/update-check.json', null, signal)
        if (signal.aborted) return
        const labels = { newer: '有新版本', same: '与分支版本号一致', ahead: '本地版本领先' }
        if (!Object.hasOwn(labels, result.relation)) throw Error('无法识别分支版本')
        updateLine.textContent = labels[result.relation] + ' · ' + project.branch + ' v' + result.latest
      } catch (err) { if (!signal.aborted) updateLine.textContent = err.message }
    })
    const lines = [project.name + ' v' + project.version, project.repository + ' (' + project.branch + ')']
    for (const group of groups) {
      lines.push('', group.title)
      const list = el(section(group.title), 'dl')
      list.className = 'sw-diagnostic-list'
      for (const { label, detail, status } of group.rows) {
        const item = el(list, 'div')
        el(item, 'dt', label)
        let text = detail
        if (label === '本次启动') text = verificationTime.format(new Date(detail)) + '（北京时间）'
        if (label === 'DSH 版本' && detail === '宿主未提供') {
          const boot = window.__DSH_BOOT__
          const version = [boot?.dshVersion, boot?.version, boot?.appVersion, boot?.build?.version, boot?.package?.version, boot?.pkg?.version]
            .find(v => typeof v === 'string' && /^\d+\.\d+[.\w+-]*$/.test(v))
          if (version) text = version + '（网页宿主）'
        }
        el(item, 'dd', text).dataset.status = status
        lines.push(label + ' · ' + text)
      }
    }
    control(header, '复制诊断信息', async () => {
      const text = [...lines, '', updateLine.textContent].join('\n')
      try {
        await navigator.clipboard.writeText(text)
        if (!signal.aborted) status.textContent = '已复制诊断信息'
      } catch {
        if (signal.aborted) return
        const box = header.querySelector('textarea') || el(header, 'textarea')
        box.setAttribute('aria-label', '诊断信息')
        box.readOnly = true
        box.value = text
        box.select()
        status.textContent = '已选中诊断信息，可手动复制'
      }
    })
    control(header, '重新自检', render)
  }

  const tabs = { '插件设置':hub,'挂件外观与音效':()=>widgetPage('widget'),'用量与预算':()=>widgetPage('ledger'),'版本与自检':diagnostics,'行动与运行记录':activityOverview,'全局作息':()=>background('daily'),'模型与充值':()=>accounts('model'),'浏览手账':journal, '后台任务':background, '人格与记忆':personality, '浏览与发言':browsing,
    '账号与连接':accounts, 'QQ 群权限':() => qqPermissions().catch(err=>{if (!lifetime.signal.aborted && current==='QQ 群权限') status.textContent=err.message}) }

  function navigate(tab,day,bvid) {
    const target = tabName(tab)
    if (!Object.hasOwn(tabs,target) && !state?.plugins?.some(p=>target==='plugin:'+p.id) && !(target?.startsWith('plugin:') && !state)) return
    if (target==='浏览手账' && day) {journalDay=day;journalVideo=bvid}
    if (!state) {
      current = target
      if (target === '版本与自检') return render()
      return loadSettings()
    }
    if (current===target && !settingsChanged && !pendingWrites.size) {
      if (journalView && day) {
        journalVideo=undefined
        return journalView.selectDay(day,bvid).catch(err=>{if(current===target) status.textContent=err.message})
      }
      return
    }
    current=target
    root.scrollTop=0
    const focusPage=()=>nav.querySelector('[aria-current=page]')?.focus({preventScroll:true})
    if (target !== '版本与自检' && (settingsChanged || pendingWrites.size)) return reload().then(focusPage)
    render()
    focusPage()
  }
  function render() {
    pageLifetime?.abort()
    pageLifetime=new AbortController()
    taskView = journalView = personaView = interestLines = null
    nav.replaceChildren()
    page.replaceChildren()
    status.textContent=''
    const plugin=state?.plugins.find(p=>current==='plugin:'+p.id)
    if (!plugin && !Object.hasOwn(tabs,current)) current='插件设置'
    const title=plugin?.name || ({'插件设置':'设置首页','人格与记忆':'鲸鱼人设与记忆','全局作息':'睡眠作息'})[current] || current
    if (current!=='插件设置') {
      const back=control(nav,'‹ 设置首页',()=>navigate('插件设置'))
      back.setAttribute('aria-label','返回设置首页')
      if (plugin) el(nav,'small',plugin.categoryLabel)
    }
    const crumb=el(nav,'strong',title)
    crumb.tabIndex=-1
    crumb.setAttribute('aria-current','page')
    nav.append(chatButton)
    chatButton.hidden=!state?.plugins.some(p=>p.id==='private' && p.enabled)
    if (plugin) pluginPage(plugin)
    else (tabs[current] || hub)()
  }
  const dialog=root.closest('dialog[data-whale-settings]')
  if (dialog) settingsDialogs.set(dialog,navigate)
  const chatButton = control(root,'和鲸鱼聊天',async()=>{
    const {openChat} = await import('/dsh-whale/chat.js')
    if (document.querySelector('dialog[data-whale-chat][open]')) dialog?.close()
    openChat()
  })
  chatButton.className = 'sw-open-chat'
  async function reload() {
    if (pendingWrites.size) await Promise.allSettled([...pendingWrites])
    if (lifetime.signal.aborted) return
    const signatureAtStart = signatureRevision
    const next = await call()
    if (lifetime.signal.aborted) return
    if (state && next.profile.revision < state.profile.revision) next.profile = state.profile
    if (state && signatureAtStart !== signatureRevision) next.signature = state.signature
    state = next
    settingsChanged = false
    status.textContent = ''
    render()
  }
  function loadSettings() {
    status.textContent = '正在读取设置…'
    return reload().catch(err => {
      if (lifetime.signal.aborted || current === '版本与自检') return
      status.textContent = err.message
      nav.replaceChildren()
      control(nav, '重试', loadSettings)
      control(nav, '版本与自检', () => navigate('版本与自检'))
    })
  }
  if (current === '版本与自检') render()
  else loadSettings()
  watchSnapshots(async () => {
    if (interestLines && root.isConnected) {
      await Promise.allSettled([...interestLines.values()].map(update=>update()))
    }
    if (personaView && root.isConnected) {
      const active = personaView
      const revision = signatureRevision
      try {
        const speaker = await settingsRequest(settingsUrl + '?view=speaker', null, lifetime.signal)
        if (active === personaView && revision === signatureRevision) showSignature(speaker.signature)
        if (active === personaView) await active.refreshHabits()
      } catch { /* Keep the last signature while the host is unavailable. */ }
      return
    }
    const view = taskView || journalView
    if (view && root.isConnected) await refreshView(view)
  }, lifetime.signal)
  return () => { if (dialog) settingsDialogs.delete(dialog); pageLifetime?.abort(); lifetime.abort(); root.replaceChildren() }
}

export function openSettings(initialTab,journalDay,journalVideo) {
  const existing = document.querySelector('dialog[data-whale-settings]')
  if (existing?.open) {
    if (initialTab) settingsDialogs.get(existing)?.(initialTab,journalDay,journalVideo)
    existing.focus()
    return
  }
  const { dialog, show } = whaleDialog('whaleSettings', '小鲸鱼设置')
  const scroll = el(dialog, 'div')
  scroll.className = 'sw-scroll'
  const dispose = mountSettings(scroll, initialTab,journalDay,journalVideo)
  dialog.addEventListener('close', () => { dispose(); dialog.remove() }, { once: true })
  show()
}

export function openPlugin(plugin) {
  const existing=document.querySelector('dialog[data-whale-command][open]')
  if (existing) {existing.focus();return}
  const {dialog,header,show}=whaleDialog('whaleCommand',plugin.name)
  const lifetime=new AbortController()
  const panel=el(dialog,'div')
  panel.className='sw-scroll whale-settings sw-game'
  const guide=gameHelp(dialog,header,plugin.help)
  const back=el(panel,'button','‹ 返回')
  back.onclick=()=>{
    const fromSettings=document.querySelector('dialog[data-whale-settings][open]')
    dialog.close()
    if (!fromSettings) document.dispatchEvent(new Event('dsh-whale:open-games'))
  }
  dialog.addEventListener('close',()=>{lifetime.abort();dialog.remove()},{once:true})
  if (plugin.presentation==='scorecard') {
    openScorecard(panel,plugin,lifetime.signal,guide)
    show()
    return
  }
  if (plugin.renderer) {
    const request=body=>settingsRequest(settingsUrl,{command:plugin.command,...body,pluginId:plugin.id},lifetime.signal)
    import('./'+plugin.renderer).then(({default:mount})=>{
      if (!lifetime.signal.aborted) mount(panel,back,plugin,lifetime.signal,request,gameError)
    }).catch(error=>{if (!lifetime.signal.aborted) el(panel,'p','无法打开插件界面：'+error.message)})
    show()
    return
  }
  const form=el(panel,'form')
  form.className='sw-game-form'
  const label=el(form,'label',plugin.controls?.label || '选择行动')
  const input=el(label,plugin.choices?'select':'input')
  if (plugin.choices) {
    for (const choice of plugin.choices) el(input,'option',choice).value=choice
  } else input.maxLength=300
  const submit=el(form,'button',plugin.controls?.submit || (plugin.category==='game'?'开始游玩':'开始'))
  submit.className='sw-primary'
  submit.type='submit'
  const reply=el(panel,'div')
  reply.setAttribute('role','status')
  const collection=plugin.presentation==='collection'
  let history,version=0
  function showHistory(recent) {
    history.replaceChildren()
    el(history,'h4',plugin.controls.history)
    if (!recent.length) {el(history,'small','第一条收获会记在这里。');return}
    const list=el(history,'ol')
    for (const item of recent) {
      const row=el(list,'li')
      el(row,'strong',item.title)
      const time=el(row,'time',verificationTime.format(item.at)+' 北京时间')
      time.dateTime=new Date(item.at).toISOString()
      el(row,'small',item.detail)
    }
  }
  async function loadHistory() {
    const ticket=version
    try {
      const data=await settingsRequest(settingsUrl,{action:'pluginHistory',command:plugin.command},lifetime.signal)
      if (ticket===version && !lifetime.signal.aborted) showHistory(data.recent)
    } catch(err) {
      if (ticket!==version || lifetime.signal.aborted) return
      history.replaceChildren()
      el(history,'h4',plugin.controls.history)
      el(history,'small','收获记录暂时读不到。'+err.message)
      const retry=el(history,'button','重新读取记录')
      retry.onclick=loadHistory
    }
  }
  if (collection) {
    history=el(panel,'section')
    history.className='sw-game-history'
    el(history,'h4',plugin.controls.history)
    el(history,'small','正在读取收获记录…')
    loadHistory()
  }
  form.onsubmit=event=>{event.preventDefault();play(input.value)}
  let busy=false
  async function play(action) {
    if (busy) return
    busy=true
    version++
    submit.disabled=true
    reply.textContent='…'
    try {
      const result=await settingsRequest(settingsUrl,{action:'playPlugin',command:plugin.command,input:action},lifetime.signal)
      if (lifetime.signal.aborted) return
      reply.textContent=result.text
      if (result.narrationNotice) el(reply,'small',result.narrationNotice)
      if (collection) showHistory(result.recent)
    } catch (err) {
      if (!lifetime.signal.aborted) {
        gameError(reply,err)
        if (collection) await loadHistory()
      }
    }
    finally {busy=false;submit.disabled=false}
  }
  show()
}

function gameError(node,err) {
  node.replaceChildren()
  if (err.rest) sleepNotice(node).update(err.rest.name,err.rest.wakeAt,'等醒来再一起玩。')
  else node.textContent=err.message
}

function openScorecard(panel,plugin,signal,guide) {
  panel.classList.add('sw-puzzle')
  const progress=el(panel,'small')
  const form=el(panel,'form')
  form.className='sw-game-form'
  const label=el(form,'label',plugin.controls.label)
  const input=el(label,'input')
  input.placeholder=plugin.controls.placeholder
  input.maxLength=100
  const submit=el(form,'button',plugin.controls.submit)
  submit.className='sw-primary'
  submit.type='submit'

  const actions=el(panel,'div')
  actions.className='sw-quiz-actions'
  const ask=button(actions,'问鲸鱼',()=>{questions.hidden=!questions.hidden;ask.setAttribute('aria-expanded',String(!questions.hidden));if(!questions.hidden) question.focus()})
  ask.setAttribute('aria-expanded','false')
  const reset=button(actions,'重置题目',()=>{
    if (card.history.length || card.hints?.length) {
      confirm.hidden=false
      keep.focus()
    } else play(card.reset)
  })
  const next=button(actions,'下一题',()=>play(card.next))
  const confirm=el(panel,'div')
  confirm.className='sw-quiz-confirm'
  confirm.hidden=true
  el(confirm,'span','换一道新题？本题的猜测和提示会一起清空。')
  const keep=button(confirm,'接着猜',()=>{confirm.hidden=true;reset.focus()})
  const change=button(confirm,'确认换题',()=>play(card.reset))
  const questions=el(panel,'form')
  questions.className='sw-game-form'
  questions.hidden=true
  const qLabel=el(questions,'label','问条线索 · 不占猜测次数')
  const question=el(qLabel,'input')
  question.maxLength=240
  const send=el(questions,'button','提问')
  send.type='submit'
  const message=el(panel,'div')
  message.setAttribute('role','status')
  const suggestions=el(panel,'div')
  const notebook=el(panel,'details')
  el(notebook,'summary','问过的线索')
  const notes=el(notebook,'dl')
  const history=el(panel,'div')
  let busy=false,card
  function render(board) {
    const newRound=card?.roundId!==board.roundId
    card=board
    if (newRound || board.next) {
      input.value=question.value=''
      questions.hidden=true
      ask.setAttribute('aria-expanded','false')
      notebook.open=false
    }
    message.textContent=board.caption
    progress.textContent=[board.range,board.progress].filter(Boolean).join(' · ')
    guide.textContent=[plugin.help,board.rules].filter(Boolean).join('\n')
    confirm.hidden=true
    next.hidden=!board.next
    form.hidden=Boolean(board.next)
    reset.hidden=!board.reset || Boolean(board.next)
    ask.hidden=!board.question || Boolean(board.next)
    if (board.question) {ask.textContent=board.question.label;question.placeholder=board.question.placeholder}
    suggestions.replaceChildren()
    for (const name of board.suggestions) {
      button(suggestions,name,()=>{input.value=name;input.focus()})
    }
    notebook.hidden=!board.hints?.length
    notes.replaceChildren()
    for (const row of board.hints ?? []) {
      el(notes,'dt',row.question)
      el(notes,'dd',row.answer)
    }
    history.replaceChildren()
    for (const [i,row] of board.history.entries()) {
      const guess=document.createElement('details')
      guess.className='sw-comparison';guess.open=row.name===board.focus
      el(guess,'summary','第 '+(i+1)+' 猜 · '+row.name)
      const grid=el(guess,'dl'), groups=new Map()
      for (const clue of row.clues) {
        if (clue.group && !groups.has(clue.group)) {
          const section=el(guess,'details')
          el(section,'summary',clue.group)
          groups.set(clue.group,el(section,'dl'))
        }
        const cell=el(groups.get(clue.group) ?? grid,'div')
        cell.dataset.match=clue.state
        el(cell,'dt',clue.label)
        const value=el(cell,'dd',clue.value)
        el(value,'small',clue.state+(clue.detail?' · '+clue.detail:'')+(clue.direction==='↑'?' · 谜底更高 ↑':clue.direction==='↓'?' · 谜底更低 ↓':''))
      }
      history.prepend(guess)
    }
  }
  async function play(value) {
    if (busy) return
    busy=true
    for (const b of [submit,next,reset,change,send,ask]) b.disabled=true
    if (card?.question && value.startsWith(card.question.prefix)) message.textContent='鲸鱼正琢磨你问的这条线索…'
    try {
      const {board}=await settingsRequest(settingsUrl,{action:'playPlugin',command:plugin.command,input:value,roundId:card?.roundId},signal)
      if (signal.aborted) return
      render(board)
      if (board.question && value.startsWith(board.question.prefix)) question.select()
      else if (!board.suggestions.length && input.value.trim()===value) input.select()
    } catch(err) {if (!signal.aborted) gameError(message,err)}
    finally {
      busy=false
      for (const b of [submit,next,reset,change,send,ask]) b.disabled=false
    }
  }
  reset.hidden=ask.hidden=next.hidden=notebook.hidden=true
  form.onsubmit=event=>{
    event.preventDefault()
    const guess=input.value.trim()
    if (!guess || !card) return
    if (guess===card.reset) {reset.click();return}
    if (card.question && guess.startsWith(card.question.prefix)) {
      questions.hidden=false
      ask.setAttribute('aria-expanded','true')
      question.value=guess.slice(card.question.prefix.length)
      question.focus()
      return
    }
    play(guess)
  }
  questions.onsubmit=event=>{
    event.preventDefault()
    if (card?.question && question.value.trim()) play(card.question.prefix+question.value.trim())
  }
  play('')
}
