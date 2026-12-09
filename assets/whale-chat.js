import { settingsRequest, openSettings } from '/dsh-whale/social-settings.js'
import { el as add, button, sleepNotice, whaleDialog, watchSnapshots } from '/dsh-whale/social-ui.js'

const randomId = bytes => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), value => value.toString(16).padStart(2, '0')).join('')
function threadKey() {
  let key = localStorage.getItem('sw-private-thread')
  if (!key || !/^[a-f0-9]{64}$/.test(key)) {
    key = randomId(32)
    localStorage.setItem('sw-private-thread', key)
  }
  return key
}
let conversation
document.addEventListener('dsh-whale:signature', event => conversation?.updateSignature(event.detail))
document.addEventListener('dsh-whale:speaker', event => conversation?.updateName(event.detail))

export function openChat({share}={}) {
  if (!conversation?.dialog.isConnected) conversation = createConversation()
  conversation.open(share)
}

function createConversation() {
  const { dialog, header, heading, react, show } = whaleDialog('whaleChat', '小鲸鱼')
  const identity = add(header, 'div')
  identity.className = 'sw-chat-identity'
  identity.appendChild(heading)
  heading.id = 'sw-chat-name'
  dialog.removeAttribute('aria-label')
  dialog.setAttribute('aria-labelledby', heading.id)
  const signature = add(identity, 'span')
  signature.className = 'sw-signature'
  function showSettings(tab) {
    if (document.querySelector('dialog[data-whale-settings][open]')) dialog.close()
    openSettings(tab)
  }
  button(header, '小鲸鱼设置', () => showSettings())
  const thread = add(dialog, 'div')
  thread.className = 'sw-chat-thread'
  const older = button(thread, '查看更早的消息', () => restore(true))
  older.hidden = true
  const log = add(thread, 'div')
  log.className = 'sw-chat-log'
  log.setAttribute('role', 'log')
  log.setAttribute('aria-label', '聊天记录')
  const aside = add(thread,'div')
  aside.className = 'sw-chat-aside'
  aside.setAttribute('aria-live','polite')
  aside.hidden = true
  const status = add(thread, 'div')
  status.className = 'sw-status'
  status.setAttribute('role', 'status')
  const compose = add(dialog, 'div')
  compose.className = 'sw-compose'
  const form = add(compose, 'form')
  const input = add(form, 'textarea')
  input.rows = 2
  input.maxLength = 1200
  input.setAttribute('aria-label', '发给鲸鱼的消息')
  input.placeholder = '问问鲸鱼，或告诉它去做什么…'
  const send = add(form, 'button', '发送')
  send.type = 'submit'
  send.className = 'sw-primary'

  let cursor, retry, refreshTimer, latestPage
  let loading = false, generation = 0, asleep = false, waiting = false, queued = 0, retryAt = 0
  let sleepCard,wakeAt
  function showPresence() {
    const name = heading.textContent
    if (asleep) {
      if (!sleepCard) { aside.replaceChildren(); sleepCard=sleepNotice(aside) }
      sleepCard.update(name,wakeAt,queued?'留言已收好，睡醒一起回':'可以先留言，睡醒一起回')
      aside.hidden=false
      return
    }
    sleepCard?.remove()
    sleepCard=null
    aside.textContent = queued ? (retryAt > Date.now() ? '留言已保存，暂时未能回复，稍后会再试。' : name+'醒了，正在看你的留言。') :
      waiting ? name+'抬起眼睛，静静地望向你。' : ''
    aside.hidden = !aside.textContent
  }
  let revision = -1
  function updateName(speaker) {
    if (!speaker?.name || speaker.revision < revision) return
    revision = speaker.revision
    heading.textContent = speaker.name
    showPresence()
    if (typeof speaker.signature === 'string') signature.textContent = speaker.signature
  }
  let identityRequest = 0
  function updateSignature(text) {
    identityRequest++
    signature.textContent = text
  }
  async function readIdentity() {
    const request = ++identityRequest
    try {
      const speaker = await settingsRequest('/dsh-whale/social-settings.json?view=speaker')
      if (request === identityRequest) updateName(speaker)
    }
    catch { /* Keep the last displayed identity when the host is unavailable. */ }
  }
  function display(speaker, content) {
    const row = add(log, 'article')
    row.dataset.speaker = speaker
    row.setAttribute('aria-label', speaker === 'whale' ? '鲸鱼的消息' : '你的消息')
    const bubble = add(row, 'div')
    bubble.className = 'sw-bubble'
    add(bubble, 'p', content)
    return row
  }
  function showAnswer(answer) {
    const bubble = display('whale', answer.text).querySelector('.sw-bubble')
    for (const source of answer.sources || []) {
      const link = add(bubble, 'a', '查看原页 · ' + source.title)
      link.href = source.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
    }
    if (answer.settingsPage) {
      const label={'plugin:bili':'刷 B 站','plugin:tieba':'逛贴吧'}[answer.settingsPage] || answer.settingsPage
      button(bubble,'在「'+label+'」查看',()=>showSettings(answer.settingsPage))
    }
    for (const suggestion of answer.suggestions || []) button(bubble, suggestion, () => submit(suggestion))
    return bubble.parentElement
  }
  function paint(page, previous, keepOlder) {
    const height = thread.scrollHeight
    const nearBottom = height-thread.scrollTop-thread.clientHeight < 36
    const first = page.turns[0]?.id
    const old = [...log.children]
    const signature = JSON.stringify(page.turns)
    const redraw = !keepOlder || signature !== latestPage
    if (!previous && redraw) {
      for (const node of old) {
        if (!keepOlder || !first || !node.dataset.turn || Number(node.dataset.turn)>=first) node.remove()
      }
    }
    for (const row of redraw ? page.turns : []) {
      if (row.question) display('user',row.question).dataset.turn = row.id
      if (row.answer) showAnswer(row.answer).dataset.turn = row.id
    }
    if (previous) log.append(...old)
    else latestPage = signature
    if (previous || !keepOlder || !cursor || (first && first<=cursor)) {
      cursor = first
      older.hidden = !page.more
    }
    asleep = page.presence.asleep
    wakeAt=page.presence.changesAt
    queued = page.queued
    retryAt = page.retryAt
    waiting = page.waiting
    showPresence()
    status.textContent = page.pending && !queued ? '正在回复…' : ''
    if (previous) thread.scrollTop += thread.scrollHeight-height
    else if (redraw && (!keepOlder || nearBottom)) thread.scrollTop = thread.scrollHeight
  }
  function schedule(page) {
    clearTimeout(refreshTimer)
    if (!dialog.open || document.hidden) return
    const delay = page.pending || (page.queued && !page.presence.asleep && !(page.retryAt>Date.now())) ? 5000 : 60000
    refreshTimer = setTimeout(() => restore(false,false,true), Math.max(1000,Math.min(delay,page.presence.changesAt-Date.now()+200)))
  }
  let pendingShare
  async function restore(previous = false, enter = false, passive = false) {
    if (send.disabled || loading || !dialog.open || (passive && document.hidden)) return
    const ticket = generation
    const share=previous?undefined:pendingShare
    loading = true
    if (!passive) send.disabled = true
    older.disabled = true
    let page
    try {
      page = await settingsRequest('/dsh-whale/chat.json', { action:share?'share':'history',bvid:share,thread:threadKey(),before:previous?cursor:undefined })
      if (share && pendingShare===share) pendingShare=undefined
      if (ticket!==generation || !dialog.open) return
      paint(page,previous,passive)
      schedule(page)
    } catch (err) {
      if (ticket===generation) {
        if (share && pendingShare===share && (err.status===404 || err.status===409)) pendingShare=undefined
        status.textContent = err.message
        if (dialog.open) refreshTimer = setTimeout(()=>restore(false,enter,true),15000)
      }
    } finally { loading = false; if (!passive) send.disabled = false; older.disabled = false }
    if (pendingShare && pendingShare!==share && dialog.open) { restore(); return }
    if (share || !enter || !page?.canOpen || ticket!==generation || !dialog.open) return
    // Opening topics may need a model call. The composer is already available.
    try {
      const opened = await settingsRequest('/dsh-whale/chat.json',{action:'open',thread:threadKey()})
      if (ticket===generation && dialog.open) { paint(opened,false,true); schedule(opened) }
    } catch { /* A failed opening never interrupts the user's own turn. */ }
  }
  async function submit(message, fromInput = false) {
    if (send.disabled || !message) return
    send.disabled = true
    generation++
    clearTimeout(refreshTimer)
    input.readOnly = true
    waiting = false
    showPresence()
    status.textContent = asleep || queued ? '正在保存留言…' : '正在回复…'
    const userRow = display('user', message)
    thread.scrollTop = thread.scrollHeight
    if (!asleep) react()
    if (fromInput) input.value = ''
    try {
      if (retry?.message !== message) retry = { message, requestId: randomId(16) }
      const answer = await settingsRequest('/dsh-whale/chat.json', { ...retry, thread: threadKey() })
      retry = undefined
      if (answer.queued) {
        asleep = answer.presence.asleep
        wakeAt=answer.presence.changesAt
        queued++
        userRow.querySelector('p').textContent = answer.question
        status.textContent = ''
        showPresence()
        return
      }
      if (answer.settingsPage && !answer.localOnly && !answer.omitFromHistory) {
        document.dispatchEvent(new Event('dsh-whale:chat-settings-saved'))
      }
      if (answer.settingsPage === '人格与记忆') readIdentity()
      status.textContent = ''
      showAnswer(answer)
      if (answer.omitFromHistory) userRow.querySelector('p').textContent = '账号与连接'
      if (answer.localOnly) userRow.querySelector('p').textContent = 'QQ 群权限'
    } catch (err) {
      status.textContent = err.message
      userRow.remove()
      if (fromInput) input.value = message
    } finally {
      input.readOnly = false
      send.disabled = false
      if (dialog.open) refreshTimer = setTimeout(()=>restore(false,false,true),pendingShare?0:queued?1000:60000)
      thread.scrollTop = thread.scrollHeight
      if (fromInput && dialog.matches(':modal') && document.activeElement === document.body) input.focus({ preventScroll: true })
    }
  }
  form.onsubmit = event => { event.preventDefault(); submit(input.value.trim(), true) }
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      form.requestSubmit()
    }
  }
  let watcher
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      watcher?.abort(); clearTimeout(refreshTimer)
      sleepCard?.remove(); sleepCard=null
    }
  })
  function open(share) {
    if (share) pendingShare=share
    show()
    input.focus()
    readIdentity()
    restore(false,true)
    watcher?.abort()
    watcher = new AbortController()
    watchSnapshots(readIdentity, watcher.signal)
    document.addEventListener('visibilitychange',()=>{
      if (!document.hidden) restore(false,false,true)
    },{signal:watcher.signal})
  }
  return { dialog, updateName, updateSignature, open }
}
