import { rememberInput } from './social-ui.js'

const taskModules=new Map()
const zone = 'Asia/Shanghai'
const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(new Date())
const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const dated = new Intl.DateTimeFormat('zh-CN',{timeZone:zone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const platformNames=plugins=>Object.fromEntries(plugins.filter(p=>p.feed || p.channel).map(p=>[p.id,p.feed?.label || p.channel.label]))

export function recentTaskRows(data) {
  const jobs=data.jobs.map(j=>({id:j.id==='roam'?'tieba':j.id.replace(/^roam\./,''),at:j.at,label:j.id==='roam'?'逛帖':j.id.startsWith('roam.')?'浏览':'巡检',status:j.status}))
  const sends=data.replies.map(r=>({id:r.channel,at:r.at,label:'接话',status:r.state}))
  const viewings=(data.recentRounds ?? data.rounds ?? []).map(r=>({id:'bili',at:r.at,label:'后台观影',status:r.status}))
  return [...jobs,...sends,...viewings].sort((a,b)=>b.at-a.at)
}

export function mountTasks({el,section,control,field,callStatus,save,state,status,only}) {
  const names=platformNames(state.plugins)
  const channels=Object.fromEntries(state.plugins.filter(p=>p.channel).map(p=>[p.id,p.channel.label]))
  const feeds=state.plugins.filter(p=>p.feed)
  const home=section(only==='daily'?'全局作息':'后台任务')
  const stateLine=el(home,'small')
  const globalButtons=el(home,'div')
  const picker=el(home,'div')
  picker.className='sw-task-picker'
  picker.setAttribute('role','group');picker.setAttribute('aria-label','选择任务平台')
  const panes=new Map(), tabs=new Map(), events=new Map(), blocked=new Map()
  const catalog=el(home,'details')
  catalog.className='sw-action-list'
  el(catalog,'summary','鲸鱼的行动清单')
  const rules=el(catalog,'div')
  for (const [id,label] of [...Object.entries(names),['daily','作息']]) {
    const pane=section(label==='作息'?'睡眠与起床':label+'任务',!only || only===id?home:document.createDocumentFragment())
    pane.className='sw-task-pane'
    pane.dataset.channel=id
    panes.set(id,pane)
    tabs.set(id,control(picker,label,()=>select(id)))
  }
  function select(id) {
    for (const [key,pane] of panes) {
      pane.hidden=key!==id
      tabs.get(key).setAttribute('aria-pressed',String(key===id))
    }
  }
  select(only || Object.keys(names)[0] || 'daily')
  picker.hidden=Boolean(only)
  globalButtons.hidden=Boolean(only)
  catalog.hidden=Boolean(only && only!=='daily')
  const presence=panes.get('daily')
  let savedSleep = state.profile.routine.sleep
  const [start, end] = savedSleep.split('-')
  const bedtime = field(presence,'入睡（北京时间）',start,5,'time')
  const wake = field(presence,'起床（北京时间）',end,5,'time')
  const bedtimeDraft=rememberInput('routine/bedtime',bedtime)
  const wakeDraft=rememberInput('routine/wake',wake)
  el(presence,'small','睡眠时暂停鲸鱼的全部行动。主人可以留言，鲸鱼醒来再读。')
  control(presence,'保存睡眠作息',async()=>{
    await save({action:'chatSleep',sleep:bedtime.value+'-'+wake.value})
    sync()
    await refresh()
  })
  const switches = new Map()
  function toggle(parent,channel,label) {
    const button = control(parent,label,async()=>{
      await save({action:'activity',channel,enabled:!state.profile.activity[channel]})
      sync()
      if (channel === 'roam') await refresh()
    })
    button.className = 'sw-task-switch'
    switches.set(channel,button)
  }
  toggle(globalButtons,'roam','自动逛'+Object.values(state.connections.platforms).map((p,i)=>(i && /^[A-Za-z]/.test(p.label)?' ':'')+p.label).join('和'))
  const roaming=new Map()
  for (const [id,label] of feeds.map(p=>[p.id,p.feed.label])) {
    const btn=control(panes.get(id),'自动逛'+label,async()=>{
      await save({action:'roaming',platform:id,enabled:!state.profile.roaming[id]})
      sync();await refresh()
    })
    btn.className='sw-task-switch'
    roaming.set(id,btn)
  }
  control(globalButtons,'暂停全部自动回复',async()=>{await save({action:'pauseReplies'}); sync()})
  const panels=[]
  const loading=Promise.all(state.plugins.filter(p=>panes.has(p.id) && (!only || only===p.id)).map(async plugin=>{
    const parent=panes.get(plugin.id)
    if (plugin.taskHint) el(parent,'small',plugin.taskHint)
    if (!plugin.taskPanel) return
    const panel=el(parent,'div')
    let module=taskModules.get(plugin.taskPanel)
    if (!module) {
      module=await import('/dsh-whale/'+plugin.taskPanel)
      taskModules.set(plugin.taskPanel,module)
      if (!home.isConnected) return
    }
    const view=module.mount({panel,el,field,control,state,status,save,refresh,clock,today})
    view.sync()
    panels.push({...view,id:plugin.id})
  }))
  for (const [id,label] of Object.entries(channels)) {
    toggle(panes.get(id),id,label+'接话')
    blocked.set(id,el(panes.get(id),'small'))
  }
  function sync() {
    if (savedSleep !== state.profile.routine.sleep) {
      if (bedtime.value+'-'+wake.value === savedSleep) [bedtime.value,wake.value] = state.profile.routine.sleep.split('-')
      savedSleep = state.profile.routine.sleep
      const [start,end]=savedSleep.split('-')
      bedtimeDraft.saved(start)
      wakeDraft.saved(end)
    }
    for (const [id,button] of switches) button.setAttribute('aria-pressed',String(Boolean(state.profile.activity[id])))
    for (const [id,btn] of roaming) btn.setAttribute('aria-pressed',String(!!state.profile.roaming[id]))
    for (const [id,line] of blocked) {
      const draftBlocked=state.profile.platforms[id]?.drafts===false
      const paused=Boolean(draftBlocked && state.profile.activity[id])
      const btn=switches.get(id)
      btn.disabled=draftBlocked && !paused
      btn.setAttribute('aria-disabled',String(btn.disabled))
      btn.dataset.paused=String(paused)
      if (paused) btn.setAttribute('aria-pressed','mixed')
      line.textContent=paused?'发言草稿已关闭。保存草稿权限后会恢复接话，也可以点上方按钮关闭接话。':
        draftBlocked?'先勾选并保存本平台的发言草稿权限，即可开启接话。':''
      line.hidden=!draftBlocked
    }
    for (const view of panels) view.sync()
  }
  sync()
  for (const id of Object.keys(names)) {
    const recent=el(panes.get(id),'details')
    recent.className='sw-task-config'
    el(recent,'summary','最近运行记录')
    events.set(id,el(recent,'div'))
  }
  let request = 0
  async function refresh() {
    const ticket=++request
    await loading
    if (!home.isConnected || ticket!==request) return
    const requests=new Map()
    function load(day) {
      if (!requests.has(day)) requests.set(day,callStatus(day))
      return requests.get(day)
    }
    const [data]=await Promise.all([load(today()),...panels.map(async panel=>{
      const day=panel.day?.() || today()
      const data=await load(day)
      if (home.isConnected && ticket===request && (!panel.day || panel.day()===day)) panel.render(data.pluginTasks?.[panel.id] || data,day)
    })])
    if (!home.isConnected || ticket!==request) return
    stateLine.textContent=(data.presence.asleep?'睡眠中 · '+clock.format(data.presence.changesAt)+' 起床':'清醒中 · '+clock.format(data.presence.changesAt)+' 入睡')+'（北京时间）'
    rules.replaceChildren()
    for (const action of data.actions) {
      const row=el(rules,'p')
      el(row,'strong',action.group+' · '+action.label)
      el(row,'small',action.rules.join('、')+(action.blocked?(data.presence.asleep?' · 睡眠中':' · 待满足「'+action.blocked+'」'):''))
    }
    const recentRows=recentTaskRows(data)
    for (const [id,box] of events) {
      box.replaceChildren()
      const rows=recentRows.filter(r=>r.id===id)
      for (const r of rows) el(box,'p',dated.format(r.at)+' · '+r.label+' · '+r.status)
      if (!rows.length) el(box,'small','暂无运行记录。')
    }
  }
  return {sync,refresh}
}

export function mountJournal({el,section,control,field,call,status,initialDay,initialVideo,rememberDay,plugins}) {
  const channels=platformNames(plugins)
  const panel = section('浏览手账')
  const date = field(panel,'查看日期（北京时间）',initialDay || today(),10,'date')
  rememberInput('journal/date',date,{base:'',selection:true})
  if (initialDay) date.value=initialDay
  const list = el(panel,'div')
  list.className = 'sw-journal'
  let items = [], page = 0, hasMore = false, request = 0, snapshot, focusVideo = initialVideo
  const key = row=>row.platform+'/'+row.id
  function render() {
    const expanded = new Set([...list.querySelectorAll('details[open]')].map(node=>node.dataset.item))
    list.replaceChildren()
    if (!items.length) el(list,'p','这一天还没有浏览记录。')
    for (const row of items) {
      const card = el(list,'details')
      card.dataset.item = key(row)
      const heading = el(card,'summary')
      const level=row.video?.level
      const origin={background:'后台',chat:'私聊',manual:'手动'}
      const times=[[row.discoveredAt,(origin[row.origin] || '')+'发现'],[row.video?.at,(origin[row.video?.origin] || '')+'观影笔记'],
        [row.manualAt,'手动打开或阅读'],[row.discussedAt,'私聊提到'],[row.share?.at,'生成分享']].filter(([at])=>Number.isFinite(at)).sort((a,b)=>b[0]-a[0])
      el(heading,'small',[channels[row.platform],clock.format(row.at)+' '+(times[0]?.[1] || '活动'),level].filter(Boolean).join(' · '))
      el(heading,'strong',row.title)
      if (times.length>1) el(card,'small',times.map(([at,label])=>clock.format(at)+' '+label).join(' · '))
      const video = row.video
      if (row.summary || video?.summary || row.description) el(card,'p',row.summary || video?.summary || row.description)
      if (row.opinion) el(card,'p','鲸鱼的看法 · '+row.opinion)
      if (video) {
        el(card,'h5','观影日记'); el(card,'p',video.diary)
        if (video.reflection) {el(card,'h5','自留手记'); el(card,'p',video.reflection)}
        el(card,'small',Object.entries(video.coverage || {}).map(([kind,n])=>kind+' '+n).join(' · '))
        for (const m of video.marks || []) {
          const stamp=m.at==null?'':' '+Math.floor(m.at/60)+':'+String(m.at%60).padStart(2,'0')
          el(card,'p',m.kind+stamp+' · '+m.note)
        }
        if (video.missing?.length) el(card,'small','未取得 · '+video.missing.join('、'))
      }
      if (row.share) {
        const share = row.share
        const delivery = {widget:'挂件收件箱',dm:'私信',at:'评论区 @'}
        el(card,'h5','主动分享')
        el(card,'p',(delivery[share.delivery] || share.channel)+' · '+share.status)
        if (share.reason) el(card,'p',share.reason)
        control(card,'和鲸鱼聊这条',async()=>{
          const {openChat}=await import('/dsh-whale/chat.js')
          panel.closest('dialog')?.close()
          openChat({share:share.bvid})
        })
        if (share.receipt) el(card,'small','平台回执 '+share.receipt)
      }
      if (/^https?:\/\//i.test(row.url || '')) {
        const link = el(card,'a',video?'查看视频 ↗':'查看原页 ↗')
        link.href=row.url; link.target='_blank'; link.rel='noopener noreferrer'
      }
      card.open = expanded.has(key(row)) || (row.platform==='bili' && row.id===focusVideo)
      if (row.platform==='bili' && row.id===focusVideo) card.scrollIntoView({block:'nearest'})
    }
    focusVideo = undefined
    function turn(next) {
      page = next
      return refresh()
    }
    if (page>0) control(list,'上一页',()=>turn(page-1))
    if (hasMore) control(list,'下一页',()=>turn(page+1))
  }
  async function refresh() {
    const day = date.value
    const ticket = ++request
    if (!day) return
    const thread=localStorage.getItem('sw-private-thread')
    const data = await call({action:'readingJournal',day,page,focus:focusVideo,thread:/^[a-f0-9]{64}$/.test(thread)?thread:undefined})
    if (ticket!==request || !panel.isConnected || date.value!==day) return
    const next = JSON.stringify(data)
    if (snapshot===next && !focusVideo) return
    snapshot = next
    items = data.items
    page = data.page
    hasMore = data.hasMore
    render()
  }
  function selectDay(day,bvid) {
    date.value=day
    rememberDay(day)
    focusVideo=bvid
    snapshot=undefined
    page=0
    list.replaceChildren()
    return refresh()
  }
  date.onchange=()=>selectDay(date.value).catch(err=>{if(panel.isConnected) status.textContent=err.message})
  return {refresh,selectDay}
}
