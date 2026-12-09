export function loadWhaleTheme() {
  if (document.querySelector('link[data-whale-theme]')) return
  const sheet = document.createElement('link')
  sheet.rel = 'stylesheet'
  sheet.href = '/dsh-whale/social-ui.css'
  sheet.dataset.whaleTheme = ''
  document.head.appendChild(sheet)
}

export function el(parent, tag, text) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  parent.appendChild(node)
  return node
}

export function button(parent, label, action) {
  const node = el(parent, 'button', label)
  node.type = 'button'
  node.onclick = action
  return node
}

const sleepScenes = [
  { image:'/dsh-whale/sleep-moon.webp', caption:'枕着小月牙，已经睡熟啦。' },
  { image:'/dsh-whale/sleep-rice.webp', caption:'在梦里给自己留了个饭团。' },
  { image:'/dsh-whale/sleep-tail.webp', caption:'抱着尾巴，睡成了软乎乎的一团。' },
]
const wakeClock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})

// Choose once when a sleep notice appears. Status polls and renames keep the same scene.
export function sleepNotice(parent) {
  const scene=sleepScenes[Math.floor(Math.random()*sleepScenes.length)]
  const box=el(parent,'div')
  box.className='sw-sleep'
  const picture=el(box,'img')
  picture.alt=''
  picture.src=scene.image
  picture.onerror=()=>{picture.hidden=true}
  const copy=el(box,'div')
  const caption=el(copy,'strong')
  const detail=el(copy,'small')
  const action=el(detail,'span')
  const clock=el(detail,'span')
  return {
    update(name,wakeAt,hint) {
      const title=name+scene.caption
      const time=Number.isFinite(wakeAt)?wakeClock.format(wakeAt)+' 起床（北京时间）':''
      if (title!==caption.textContent) caption.textContent=title
      if (action.textContent!==hint) action.textContent=hint
      if (clock.textContent!==time) clock.textContent=time
    },
    remove:()=>box.remove(),
  }
}

// Only explicitly registered, non-secret editor fields get browser drafts.
// A draft applies to the saved value it was edited from, including false and ''.
export function rememberInput(id, input, options = {}) {
  const key = 'sw-setting-draft/' + id
  const prop = input.type === 'checkbox' ? 'checked' : 'value'
  const read = options.read || (() => input[prop])
  const apply = options.apply || (value => { input[prop] = value })
  let base = options.base ?? read()
  let owned
  try {
    owned = localStorage.getItem(key)
    const draft = JSON.parse(owned)
    if (draft?.base === base && typeof draft.value === typeof read()) {
      apply(draft.value)
      const status=input.closest('.whale-settings')?.querySelector('[role=status]')
      if (!options.selection && read()!==base && status) status.textContent='已恢复未保存的草稿。点保存后生效。'
    } else if (owned !== null) localStorage.removeItem(key)
  } catch { /* The saved server setting is available without browser storage. */ }
  function clear() {
    try { if (localStorage.getItem(key)===owned) localStorage.removeItem(key) } catch { /* Storage disabled. */ }
  }
  function capture() {
    const value = read()
    try {
      if (value !== base) {
        owned = JSON.stringify({base,value})
        localStorage.setItem(key,owned)
      } else clear()
    } catch { /* Saving explicitly still writes to the host. */ }
  }
  input.addEventListener('input',capture)
  input.addEventListener('change',capture)
  return {capture, clear, saved(value) { base=value; if (input.isConnected) capture() }}
}

let helpId = 0

// Shared preference editor. The serialized draft remains compatible with older settings pages.
export function readingTagPicker(parent,{id,label,value,catalog,status}) {
  const box=el(parent,'div')
  box.className='sw-tag-picker'
  box.setAttribute('role','group')
  box.setAttribute('aria-label',label+'优先标签')
  el(box,'strong','优先标签')
  const chips=el(box,'div')
  chips.className='sw-tag-chips'
  const extra=button(box,'…',()=>{expanded=!expanded;render();extra.focus()})
  const plus=button(box,'＋',()=>{editor.hidden=!editor.hidden;plus.setAttribute('aria-expanded',String(!editor.hidden));if (!editor.hidden) input.focus()})
  plus.setAttribute('aria-label','添加标签')
  plus.title='添加标签'
  plus.setAttribute('aria-expanded','false')
  const editor=el(box,'div')
  editor.className='sw-tag-editor'
  editor.hidden=true
  const input=el(editor,'input')
  input.type='text';input.maxLength=32;input.placeholder='新标签名称';input.setAttribute('aria-label','新标签名称')
  const submit=button(editor,'添加',()=>{
    const name=input.value.normalize('NFKC').trim()
    if (!name || name.length>32 || /[,、\p{Cc}]/u.test(name)) {status.textContent='请填写一个 1–32 字的标签。';input.focus();return}
    if (select(name)) {
      input.value='';editor.hidden=true;plus.setAttribute('aria-expanded','false');plus.focus()
    }
  })
  input.onkeydown=e=>{
    if (e.isComposing) return
    if (e.key==='Enter') { e.preventDefault();submit.click() }
    if (e.key==='Escape') {e.preventDefault();e.stopPropagation();plus.click();plus.focus()}
  }
  const key=s=>s.normalize('NFKC').trim().toLowerCase()
  const split=s=>s.split(/[,，、\n]/u).map(n=>n.trim()).filter(Boolean)
  const names=new Map(),selected=new Map()
  let expanded=false
  function addNames(items) {
    for (const n of items) if (!names.has(key(n))) names.set(key(n),n)
  }
  function restore(raw) {
    selected.clear()
    for (const n of split(raw)) selected.set(key(n),n)
    addNames(selected.values())
  }
  const read=()=>[...selected.values()].join('，')
  restore(value)
  const draft=rememberInput(id+'/interests',chips,{base:value,read,apply:restore})
  addNames(catalog)
  function select(name) {
    const k=key(name)
    if (selected.has(k)) return true
    const canonical=names.get(k) || name
    if ([...selected.values(),canonical].join('，').length>160) {status.textContent='已选标签过多，请先取消一些。';return false}
    selected.set(k,canonical);names.set(k,canonical)
    draft.capture();render()
    return true
  }
  function render() {
    const focus=document.activeElement?.dataset?.tag
    const order=[...new Set([...selected.keys(),...names.keys()])]
    const visible=expanded?order:order.slice(0,8)
    chips.replaceChildren()
    for (const k of visible) {
      const chip=button(chips,names.get(k),()=>{
        if (selected.delete(k)) {draft.capture();render()}
        else select(names.get(k))
      })
      chip.dataset.tag=k
      chip.setAttribute('aria-pressed',String(selected.has(k)))
      if (k===focus) chip.focus()
    }
    extra.hidden=order.length<=8
    extra.textContent=expanded?'收起':'…'
    extra.setAttribute('aria-expanded',String(expanded))
    extra.setAttribute('aria-label',expanded?'收起更多标签':'展开其余 '+Math.max(0,order.length-8)+' 个标签')
    extra.title=extra.getAttribute('aria-label')
  }
  render()
  return {read,select,saved:raw=>draft.saved(raw),update(items){const size=names.size;addNames(items);if (size!==names.size) render()}}
}

export function displayReadingTags(parent,names) {
  parent.hidden=!names.length
  parent.replaceChildren()
  if (names.length) {
    el(parent,'strong','最近喜欢')
    for (const name of names) el(parent,'span',name)
  }
}
// One visual label per map. Controls keep their accessible names when the label is hidden.
export function mountMapLabels(frame) {
  const label=el(frame,'span')
  label.className='sw-map-label'
  label.setAttribute('aria-hidden','true')
  label.hidden=true
  const lifetime=new AbortController()
  let active,timer,keyboard=false
  function hide() {
    clearTimeout(timer)
    label.hidden=true
    active=undefined
  }
  function show(target) {
    clearTimeout(timer)
    if (!target) {hide();return}
    if (active===target) return
    hide()
    active=target
    label.textContent=target.dataset.mapName
    label.hidden=false
    const box=frame.getBoundingClientRect(),r=target.getBoundingClientRect()
    const background=target.hasAttribute('data-map-background')
    const left=background?8:r.left-box.left+(r.width-label.offsetWidth)/2
    const top=background?8:r.bottom-box.top+2
    label.style.left=Math.max(4,Math.min(left,box.width-label.offsetWidth-4))+'px'
    label.style.top=Math.max(4,Math.min(top,box.height-label.offsetHeight-4))+'px'
  }
  function underPointer(event) {
    const target=event.target.closest('[data-map-name]')
    if (!target) return
    // A player drawing can sit over a clickable island without intercepting the click.
    for (const sprite of frame.querySelectorAll('[data-map-passive]')) {
      const r=sprite.getBoundingClientRect()
      if (event.clientX>=r.left && event.clientX<r.right && event.clientY>=r.top && event.clientY<r.bottom) return sprite
    }
    return target
  }
  const listen=(type,fn,capture=false)=>frame.addEventListener(type,fn,{capture,signal:lifetime.signal})
  function hover(e) {
    if (e.pointerType==='touch') return
    keyboard=false
    if (e.buttons) hide()
    else show(underPointer(e))
  }
  listen('pointerover',hover)
  listen('pointermove',hover)
  listen('pointerleave',e=>{if(e.pointerType!=='touch') hide()})
  listen('pointerdown',e=>{
    if(e.pointerType!=='touch') return
    keyboard=false
    show(underPointer(e))
    clearTimeout(timer)
    timer=setTimeout(hide,1200)
  })
  listen('pointercancel',hide)
  listen('scroll',hide,true)
  listen('focusin',e=>{
    if(e.target.matches(':focus-visible')) {keyboard=true;show(e.target.closest('[data-map-name]'))}
  })
  listen('focusout',()=>{if(keyboard) hide()})
  listen('keydown',e=>{
    if(e.key==='Escape' && active) {hide();e.preventDefault();e.stopPropagation()}
  })
  return {hide,dispose(){hide();lifetime.abort()}}
}

export function gameHelp(dialog, header, help) {
  const wrap = el(header, 'div')
  wrap.className = 'sw-game-help'
  const trigger = el(wrap, 'button', '?')
  trigger.type = 'button'
  trigger.setAttribute('aria-label', '玩法说明')
  const tip = el(wrap, 'div', help)
  tip.id = 'sw-game-help-' + ++helpId
  tip.setAttribute('role', 'tooltip')
  trigger.setAttribute('aria-describedby', tip.id)
  trigger.setAttribute('aria-controls', tip.id)
  let pinned = false
  function display(open) {
    tip.hidden = !open
    trigger.setAttribute('aria-expanded', String(open))
  }
  function dismiss() { pinned = false; display(false) }
  display(false)
  wrap.onpointerenter = e => { if (e.pointerType !== 'touch') display(true) }
  wrap.onpointerleave = () => { if (!pinned && !trigger.matches(':focus-visible')) display(false) }
  trigger.onfocus = () => { if (trigger.matches(':focus-visible')) display(true) }
  trigger.onblur = dismiss
  trigger.onclick = () => { pinned = !pinned; display(pinned) }
  dialog.addEventListener('pointerdown', e => { if (!wrap.contains(e.target)) dismiss() })
  dialog.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !tip.hidden) { e.preventDefault(); e.stopPropagation(); dismiss() }
  })
  return tip
}

export function whaleDialog(kind, title) {
  loadWhaleTheme()
  const dialog = el(document.body, 'dialog')
  dialog.dataset[kind] = ''
  dialog.className = 'sw-dialog'
  dialog.setAttribute('aria-label', title)
  const header = el(dialog, 'header')
  header.className = 'sw-header'
  const pet = el(header, 'button')
  pet.type = 'button'
  pet.className = 'sw-pet'
  pet.setAttribute('aria-label', '摸摸鲸鱼')
  pet.title = '摸摸鲸鱼'
  const mark = el(pet, 'img')
  mark.className = 'sw-mark'
  mark.src = '/dsh-whale/avatar.png'
  mark.alt = ''
  mark.width = 42
  mark.height = 42
  const react = () => mark.dispatchEvent(new Event('dsh-whale:pet', { bubbles: true }))
  pet.onclick = react
  const heading = el(header, 'h2', title)

  // Native dialog backdrops target the dialog itself. Both ends of the
  // gesture must be outside so selecting text across the edge stays safe.
  function outside(event) {
    if (event.target !== dialog) return false
    const rect = dialog.getBoundingClientRect()
    return event.clientX < rect.left || event.clientX >= rect.right ||
      event.clientY < rect.top || event.clientY >= rect.bottom
  }
  let backdropPointer
  dialog.addEventListener('pointerdown', event => {
    backdropPointer = event.isPrimary && event.button === 0 && outside(event) ? event.pointerId : null
  })
  dialog.addEventListener('pointerup', event => {
    if (backdropPointer !== event.pointerId || !outside(event)) backdropPointer = null
  })
  dialog.addEventListener('pointercancel', () => { backdropPointer = null })
  dialog.addEventListener('click', event => {
    if (backdropPointer != null && outside(event) && dialog.dispatchEvent(new Event('sw-backdrop-dismiss',{cancelable:true}))) dialog.close()
    backdropPointer = null
  })
  function show() {
    if (!dialog.open) dialog.showModal()
    react()
  }
  return { dialog, header, heading, react, show }
}

// Check the host when visible. Returning from a background tab checks immediately.
export function watchSnapshots(read, signal) {
  let busy = false
  async function check() {
    if (document.hidden || signal.aborted || busy) return
    busy = true
    try { await read() } finally { busy = false }
  }
  const timer = setInterval(check, 60_000)
  document.addEventListener('visibilitychange', check, { signal })
  signal.addEventListener('abort', () => clearInterval(timer), { once: true })
}
