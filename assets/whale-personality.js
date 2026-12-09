import { soulSections } from './persona-markdown.js'
import { rememberInput } from './social-ui.js'

export function readingProgress(el,parent,id,{progress:p,forming},modelConfigured) {
  const from=id==='bili'?'份观影手账':id==='tieba'?'篇选读帖子':'条阅读记录'
  el(parent,'p','近 14 天有 '+p.read+' '+from+'，其中 '+p.eligible+' 条有兴趣材料（自主选读 '+p.auto+' 条）。')
  if (p.eligible) {
    el(parent,'small','已整理 '+p.reviewed+' 条 · 待整理 '+p.pending+' 条')
    if (p.pending) el(parent,'small',p.attemptedToday?'今日已发起整理，本轮未处理的材料留到下一个清醒日。':
      modelConfigured===false?'配置 DeepSeek Key 后，鲸鱼才能整理材料。':'鲸鱼会在清醒时集中整理，每天最多一次。')
  }
  if (id==='bili') {
    if (!p.read) el(parent,'small','点「陪鲸鱼看视频」或开启自动选片，就能留下观影手账。只看推荐卡片不会产生兴趣材料。')
    if (p.noMarks) el(parent,'small',p.noMarks+' 部没有可核对的观影标注。')
    const withoutCandidate=p.read-p.noMarks-p.eligible
    if (withoutCandidate>0) el(parent,'small',withoutCandidate+' 部有观影标注，深读时未留下有效的候选兴趣。')
  } else if (id==='tieba' && (p.read>p.eligible || !p.read)) el(parent,'small','鲸鱼会攒下同吧的短摘录，只有标题时还需要更多内容。')
  if (id==='tieba' && p.pending) el(parent,'small','短摘录需同吧至少三篇、合计 90 字，才进每日整理。')
  for (const t of forming) el(parent,'p','候选 · '+t.topic+'（'+t.count+' 部作品'+(t.auto?'，含自主选读':'，待自主选读')+'）')
}

export function mountPersonality(page, {el, section, field, control, call, write, save, state, status, preview, openJournal}) {
  const menu = el(page, 'nav')
  menu.className = 'sw-persona-nav'
  menu.setAttribute('aria-label', '人格与记忆模块')
  const modules = new Map()
  let syncProfile = profile => { state.profile = profile }
  let signatureText
  let refreshHabits
  function show(title) {
    for (const [name, item] of modules) {
      item.panel.hidden = name !== title
      item.button.setAttribute('aria-pressed', String(name === title))
    }
    const item = modules.get(title)
    if (title==='平台习惯' && item.loaded && refreshHabits) {
      refreshHabits().catch(err=>{if (item.panel.isConnected) status.textContent=err.message})
    }
    if (!item.loaded) {
      item.loaded = true
      Promise.resolve().then(() => item.mount(item.panel)).catch(err => {
        if (item.panel.isConnected) {
          item.loaded=false
          item.panel.replaceChildren()
          el(item.panel,'p',err.message)
          control(item.panel,'重试',()=>{item.panel.replaceChildren(); show(title)})
        }
      })
    }
  }
  function module(title, mount) {
    const button = control(menu, title, () => show(title))
    const panel = el(page,'div')
    panel.hidden = true
    modules.set(title,{button,panel,mount,loaded:false})
  }

  let baseline = state.profile.persona
  let source = baseline.markdown
  let editSource
  let markdownDraft
  module('鲸鱼人设', panel => {
    const profile = section('昵称与签名', panel)
    const name = field(profile, '昵称', baseline.name, 32)
    const nicknameDraft=rememberInput('persona/name',name)
    const signature = el(profile, 'div')
    signature.className = 'sw-persona-signature'
    el(signature, 'small', '当前签名')
    signatureText = el(signature, 'p', state.signature || '还没有签名')
    control(profile,'编辑每日签名',()=>show('每日签名'))
    const group = section('人设章节', panel)
    const editor = state.personaEditor
    const select = el(el(group,'label','编辑章节'),'select')
    const area = field(group,'人设正文（Markdown）','',editor.maxLength,'textarea')
    area.rows = 9
    let range
    function selectSection() {
      range = select.value === 'all' ? null : soulSections(source)[Number(select.value)]
      area.value = range ? source.slice(range.start,range.end).trim() : source
    }
    function options(mode) {
      select.replaceChildren()
      const parts = soulSections(source)
      parts.forEach((part,i)=>{el(select,'option',part.title).value=String(i)})
      el(select,'option','完整 Markdown').value='all'
      select.value = mode === 'all' || !parts[mode] ? 'all' : String(mode)
    }
    editSource = (next,mode='all') => { source=next; options(mode); selectSection() }
    editSource(source,0)
    // Store the full document, even when the textarea shows only one section.
    // Install listeners after the section editor so capture sees the updated Markdown.
    syncProfile = next => {
      const latest = next.persona
      const nameEdited = name.value !== baseline.name
      const textEdited = source !== baseline.markdown
      if ((nameEdited && latest.name !== baseline.name && name.value !== latest.name) ||
          (textEdited && latest.markdown !== baseline.markdown && source !== latest.markdown)) {
        status.textContent = '人设已从其他位置更新。请重新打开设置，核对后再保存。'
        return
      }
      if (!nameEdited) name.value = latest.name
      if (!textEdited && source !== latest.markdown) editSource(latest.markdown,select.value)
      baseline = latest
      nicknameDraft.saved(latest.name)
      markdownDraft.saved(latest.markdown)
      state.profile = next
    }
    select.onchange = selectSection
    area.oninput = () => {
      if (!range) { source=area.value; options('all'); return }
      const replacement = '\n\n'+area.value+(range.end===source.length?'':'\n\n')
      source = source.slice(0,range.start) + replacement + source.slice(range.end)
      range.end = range.start + replacement.length
    }
    markdownDraft=rememberInput('persona/markdown',area,{read:()=>source,apply:value=>editSource(value,'all')})
    el(group,'small','按章节修改，或切到完整 Markdown 添加自定义二级标题。保存后用于各平台。')
    control(group,'保存人设',async()=>{
      const submittedName = name.value
      const submittedText = source
      if (baseline.name !== state.profile.persona.name || baseline.markdown !== state.profile.persona.markdown) {
        throw Error('已保存的人设发生变化，请重新打开设置核对。')
      }
      await save({action:'personaDocument',name:submittedName,markdown:submittedText})
      baseline = state.profile.persona
      if (name.value === submittedName) name.value = baseline.name
      if (source === submittedText && source !== baseline.markdown) editSource(baseline.markdown, select.value)
      nicknameDraft.saved(baseline.name)
      markdownDraft.saved(baseline.markdown)
    })
    control(group,'载入初始人设',()=>{
      editSource(editor.template,0)
      markdownDraft.capture()
      status.textContent='已载入初始正文，点「保存人设」后生效。'
    })
    control(group,'试一句已保存的人设',preview)
  })
  async function addTrait(value) {
    const line = '- '+value.replace(/\s+/g,' ').trim()
    const heading='后来养成的习惯'
    const sections=soulSections(source)
    const index=sections.findIndex(s=>s.title===heading)
    const prior=index<0?'':source.slice(sections[index].start,sections[index].end)
    let next=source
    if (!prior.split('\n').includes(line)) {
      if (index<0) next=source.trimEnd()+'\n\n## '+heading+'\n\n'+line
      else next=source.slice(0,sections[index].start)+'\n\n'+line+'\n'+source.slice(sections[index].start)
    }
    if (next.length>state.personaEditor.maxLength) throw Error('正文空间不足，请先精简人设。')
    show('鲸鱼人设')
    await Promise.resolve()
    editSource(next,index<0?sections.length:index)
    markdownDraft.capture()
    status.textContent='已带入公开人设草稿，可编辑，点「保存人设」后生效。'
  }

  module('平台习惯',async panel=>{
    const reading=section('从阅读中养成的兴趣',panel)
    const group=section('已确认的风格记忆',panel)
    const interests=el(reading,'div'),styles=el(group,'div')
    let snapshot,ticket=0
    refreshHabits=async()=>{
      if (panel.hidden || !panel.isConnected) return
      const seq=++ticket, data=await call({action:'platformHabits'})
      if (seq!==ticket || !panel.isConnected || panel.hidden) return
      const latest=JSON.stringify(data)
      if (latest===snapshot) return
      interests.replaceChildren()
      for (const [id,info] of Object.entries(data.reading)) {
        const row=el(interests,'article')
        el(row,'strong',state.connections.platforms[id].label)
        for (const t of info.topics) el(row,'p',t.topic+' · '+t.reason)
        readingProgress(el,row,id,info,state.connections.model.configured)
      }
      styles.replaceChildren()
      if (!data.memories.length) el(styles,'small','修改平台草稿后，可用「记住这次改法」留下发言习惯。')
      for(const m of [...data.memories].reverse()) {
        const row=el(styles,'article')
        el(row,'strong',(state.connections.platforms[m.platform]?.label || m.platform)+' · '+m.rule)
        el(row,'p',m.date.slice(0,10)+' · 来自「'+m.source+'」')
        if (state.personaEditor) control(row,'加入公开人设草稿',()=>addTrait(m.rule))
        control(row,'忘记',async()=>{await save({action:'forget',id:m.id});await refreshHabits()})
      }
      snapshot=latest
    }
    await refreshHabits()
  })
  if (state.personaEditor) module('长期心得',async panel=>{
    const group=section('从观影中形成的兴趣',panel)
    const {interests}=await call({action:'personaInterests'})
    const empty=()=>{if (!group.querySelector('article')) el(group,'small','同一主题积累了长期观影心得后，会出现在这里。')}
    for(const {topic,count,thought,sources} of interests) {
      const row=el(group,'article')
      el(row,'strong',topic+' · '+count+' 条观影记录')
      el(row,'p',thought)
      for (const s of sources) {
        const link=el(el(row,'p'),'a',s.title)
        link.href='https://www.bilibili.com/video/'+s.bvid+'/'
        link.target='_blank'; link.rel='noopener noreferrer'
      }
      control(row,'将主题加入公开人设草稿',()=>addTrait('最近常留意「'+topic+'」。'))
      control(row,'忘记这条心得',async()=>{await write({action:'forgetVideoMemory',topic});row.remove();empty()})
    }
    empty()
  })
  module('阅读足迹',panel=>{
    const cleanPanel = state.personaEditor && section('清理浏览记录',panel)
    control(panel,'打开浏览手账',openJournal)
    if (cleanPanel) return mountReadingCleanup(cleanPanel, { el, field, control, call, write, status, platforms:state.connections.platforms,
      refresh: async removedVideo => {
        if (removedVideo) {
          const memory = modules.get('长期心得')
          memory.loaded = false
          memory.panel.replaceChildren()
        }
        const snapshot = await call()
        state.learned = snapshot.learned
      },
    })
  })
  if (state.personaEditor) module('每日签名',async panel=>{
    const group=section('每日签名',panel)
    let {history,current} = await call({action:'signatureHistory'})
    const signature = field(group,'当前签名',current,48)
    const signatureDraft=rememberInput('signature/text',signature)
    const earlier = el(group,'details')
    function renderHistory(rows) {
      earlier.replaceChildren()
      const past = rows[0]?.text === current ? rows.slice(1) : rows
      earlier.hidden = !past.length
      el(earlier,'summary','以往的签名')
      for (const row of past) el(earlier,'p',row.day+' · '+row.text)
    }
    renderHistory(history)
    el(group,'small','最多 24 个字。手动保存立即显示，次日起按偏好自动更新。')
    control(group,'保存当前签名',async()=>{
      let result
      const submitted=signature.value
      try {
        result = await write({action:'editSignature',value:submitted,expected:current})
      } catch (err) {
        if (err.status !== 409) throw err
        const latest = await call({action:'signatureHistory'})
        current = latest.current
        signatureDraft.saved(current)
        renderHistory(latest.history)
        status.textContent = '签名已更新为「'+current+'」。如要采用输入框里的文字，请再次保存。'
        return
      }
      current=result.current
      if (signature.value===submitted) signature.value=current
      signatureDraft.saved(current)
      renderHistory(result.history)
      document.dispatchEvent(new CustomEvent('dsh-whale:signature',{detail:current}))
      status.textContent = '已保存当前签名'
    })
    const voice = field(group,'签名的补充偏好',state.profile.signatureStyle,240,'textarea')
    const voiceDraft=rememberInput('signature/style',voice)
    control(group,'保存签名偏好',async()=>{
      const submitted=voice.value
      await save({action:'signatureStyle',value:submitted})
      if (voice.value===submitted) voice.value = state.profile.signatureStyle
      voiceDraft.saved(state.profile.signatureStyle)
    })
  })
  show('鲸鱼人设')
  return {
    refreshHabits:()=>refreshHabits?.(),
    syncProfile: profile => syncProfile(profile),
    setSignature(text) {
      if (signatureText) signatureText.textContent = text || '还没有签名'
    },
  }
}

function mountReadingCleanup(group, {el, field, control, call, write, status, refresh, platforms}) {
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
  const day = field(group,'日期（北京时间）',today,10,'date')
  rememberInput('cleanup/date',day,{base:'',selection:true})
  const results = el(group,'div')
  el(group,'small','删除观影条目也会清理关联的本地分享和心得。')
  const time = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false})
  let version = 0
  day.onchange = () => loadDay(0).catch(err => { status.textContent = err.message })
  async function loadDay(page) {
    const ticket = ++version
    const query = {day:day.value,page}
    results.replaceChildren()
    if (!query.day) return
    const data = await call({action:'previewReadCleanup',...query})
    if (ticket !== version || !results.isConnected) return
    const chosen = new Set()
    if (!data.rows.length) el(results,'p','这一天没有浏览记录。')
    for (const row of data.rows) {
      const label = el(results,'label')
      label.className = 'sw-reading-choice'
      const box = el(label,'input')
      box.type = 'checkbox'
      el(label,'span',time.format(row.at)+' · '+(platforms[row.platform]?.label || row.platform)+' · '+row.title)
      box.onchange = () => {
        if (box.checked) chosen.add(row.key)
        else chosen.delete(row.key)
        remove.disabled = !chosen.size
      }
    }
    const remove = data.rows.length && control(results,'删除选中的记录',async()=>{
      day.disabled = true
      try {
        const result = await write({action:'deleteReadCleanup',...query,selected:[...chosen]})
        await loadDay(0)
        await refresh(result.removedVideo)
        status.textContent = '已删除 '+result.deleted+' 条记录。'
      } catch (err) {
        if (err.status === 409) await loadDay(0)
        throw err
      } finally { day.disabled = false }
    })
    if (remove) remove.disabled = true
    if (page) control(results,'上一页',()=>loadDay(page-1))
    if (data.hasMore) control(results,'下一页',()=>loadDay(page+1))
  }
  return loadDay(0)
}
