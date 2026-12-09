import { rememberInput } from './social-ui.js'

export function mount({panel,el,field,control,state,status,save,refresh,clock,today}) {
  const config = el(panel,'details')
  config.className = 'sw-task-config'
  el(config,'summary','B 站作息与分享')
  let baseline = state.profile.routine
  const windows = field(config,'活动时段（北京时间）',baseline.windows,64)
  el(config,'small','每天可设 1 至 3 段，用逗号分隔。与睡眠重叠的时间会跳过。')
  const dailyVideos = field(config,'每日自动观影上限（部）',baseline.dailyVideos,2,'number')
  dailyVideos.min='0'
  dailyVideos.max=String(state.maxDailyVideos)
  dailyVideos.required=true
  el(config,'small','可设 0 到 '+dailyVideos.max+' 部。设为 0 会暂停自动选片。手动看片不占额度。')
  const viewingUsage=el(config,'small')
  function check(label,checked) {
    const row = el(config,'label')
    const box = el(row,'input')
    box.type = 'checkbox'
    box.checked = checked
    row.append(' '+label)
    return box
  }
  const vision = check('读取视频画面快照',baseline.vision)
  const sharing = check('值得推荐时主动分享',baseline.share)
  const owner = field(config,'主人 B 站 UID',baseline.owner,19)
  const mode = el(el(config,'label','B 站分享方式'),'select')
  el(mode,'option','私信主人').value='dm'
  el(mode,'option','在视频评论区 @ 主人').value='at'
  mode.value = baseline.channel
  el(config,'small','留空 UID 时，推荐存入挂件收件箱。向 B 站分享每天最多两条。')
  const inputs = {windows,dailyVideos,vision,share:sharing,owner,channel:mode}
  const drafts=Object.fromEntries(Object.entries(inputs).map(([key,node])=>[key,rememberInput('routine/'+key,node)]))
  function values() {
    return {windows:windows.value.trim(),dailyVideos:dailyVideos.valueAsNumber,vision:vision.checked,share:sharing.checked,owner:owner.value.trim(),channel:mode.value}
  }
  control(config,'保存作息与分享',async()=>{
    if (!dailyVideos.checkValidity()) throw Error('请填写 0 到 '+dailyVideos.max+' 的整数部数。')
    if (Object.keys(inputs).some(key=>baseline[key] !== state.profile.routine[key])) {
      throw Error('作息已在其他位置更改，请重新打开后台任务核对。')
    }
    await save({action:'routine',...values()})
    sync()
    await refresh()
  })

  function sync() {
    const edited = values()
    const next = state.profile.routine
    if (Object.keys(inputs).some(key=>edited[key] !== baseline[key] && next[key] !== baseline[key] && next[key] !== edited[key])) {
      status.textContent = '作息已在其他位置更改，当前草稿仍在。请重新打开后台任务核对。'
      return
    }
    for (const [key,node] of Object.entries(inputs)) {
      if (edited[key] === baseline[key]) node[node.type==='checkbox'?'checked':'value'] = next[key]
      if (next[key]!==baseline[key]) drafts[key].saved(key==='dailyVideos'?String(next[key]):next[key])
    }
    baseline = next
  }
  const log = panel
  const date = field(log,'查看 B 站作息（北京时间）',today(),10,'date')
  rememberInput('tasks/date',date,{base:'',selection:true})
  const rounds = el(log,'div')
  function render(data,day) {
    if (data.viewing) viewingUsage.textContent='今天自动看了 '+data.viewing.used+' 部 · 当前每日上限 '+data.viewing.limit+' 部（北京时间）'
    rounds.replaceChildren()
    const slots = new Map(data.agenda.map(slot=>[slot.id,slot]))
    for (const row of data.rounds) slots.set(row.id,row)
    for (const slot of [...slots.values()].sort((a,b)=>a.wake-b.wake)) {
      const full=data.viewing?.today===day && data.viewing.used>=data.viewing.limit
      const info = slot.status || (!state.profile.roaming.bili ? '后台浏览已暂停' : full?'今日观影已达上限':slot.wake>Date.now() ? '计划选片' : '暂无执行记录')
      el(rounds,'p',clock.format(slot.wake)+' · '+info)
    }
    if (!slots.size) el(rounds,'p','这一天没有作息记录。')
  }
  date.onchange=()=>{rounds.replaceChildren(); refresh().catch(err=>{if(log.isConnected) status.textContent=err.message})}
  return {sync,render,day:()=>date.value}
}
