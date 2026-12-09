import { el, button, displayReadingTags,gameHelp, sleepNotice, whaleDialog, watchSnapshots } from '/dsh-whale/social-ui.js'
import { settingsRequest } from '/dsh-whale/social-settings.js'

const drafts = new Map()

export function openSocialBrowser(platform, help, view={}) {
  const { dialog, header, react, show } = whaleDialog('whaleBrowser', view.name || '浏览')
  gameHelp(dialog, header, help || '展开感兴趣的条目，查看内容或打开原页。')
  const scroll = el(dialog, 'div')
  scroll.className = 'sw-scroll'
  const status = el(scroll, 'div', '正在找感兴趣的内容…')
  status.className = 'sw-status'
  status.setAttribute('role', 'status')
  const likes=el(scroll,'div')
  likes.className='sw-reading-tags'
  likes.hidden=true
  const list = el(scroll, 'div')
  const endpoint = '/dsh-whale/social.json?platform=' + platform
  const controller = new AbortController()
  const signal = controller.signal
  let sleepCard,rest
  const sleepHint='等醒了再一起'+(view.name || '逛逛')
  function showRest(state) {
    rest=state
    if (!sleepCard) {
      status.replaceChildren()
      sleepCard=sleepNotice(status)
    }
    sleepCard.update(rest.name,rest.wakeAt,sleepHint)
    list.hidden=true
    likes.hidden=true
  }
  function clearRest() {
    sleepCard?.remove()
    sleepCard=rest=null
    list.hidden=false
  }
  document.addEventListener('dsh-whale:speaker',event=>{
    if (rest && event.detail?.name) showRest({...rest,name:event.detail.name})
  },{signal})

  function cardFor(item, allowDrafts) {
    const card = document.createElement('details')
    card.className = 'sw-card'
    const title = el(card, 'summary', item.title)
    const byline = [item.topic && (item.topic + (view.topicSuffix || '')), item.author].filter(Boolean).join(' · ')
    if (byline) el(title, 'small', byline)
    const body = el(card, 'div')
    body.className = 'sw-card-body'
    el(body, 'p', item.description || '平台未提供简介')
    const actions = el(body, 'div')
    actions.className = 'sw-actions'
    const result = el(body, 'p')
    result.setAttribute('role', 'status')
    let recorded = false
    card.addEventListener('toggle', async () => {
      if (!card.open || recorded) return
      recorded = true
      try { await settingsRequest(endpoint, { id: item.id, action: 'read' }, signal) }
      catch (err) { recorded = false; if (!signal.aborted && err.rest) showRest(err.rest) }
    })
    function call(action, params) {
      react()
      return settingsRequest(endpoint, { id: item.id, action, ...params }, signal)
    }
    function actionButton(parent, label, run) {
      const btn = button(parent, label, async () => {
        btn.disabled = true
        try { await run() } catch (err) {
          if (!signal.aborted) {
            if (err.rest) showRest(err.rest)
            else result.textContent = err.message
          }
        } finally { btn.disabled = false }
      })
      return btn
    }
    actionButton(actions, '总结标题和简介', async () => {
      result.textContent = '正在总结…'
      result.textContent = (await call('summary')).summary
    }).className = 'sw-primary'
    if (view.watch) actionButton(actions,'陪鲸鱼看视频',async()=>{
      result.textContent='正在看字幕、热评和画面…'
      const {report}=await settingsRequest('/dsh-whale/social-settings.json',{action:'watchVideo',bvid:item.id},signal)
      result.textContent=[report.summary,...report.marks.map(m=>m.kind+' · '+m.note),'已保存到浏览手账。'].join('\n')
    })
    const opinion = el(body, 'p')
    opinion.setAttribute('role', 'status')
    actionButton(actions, '听听鲸鱼的看法', async () => {
      opinion.textContent = '正在思考…'
      try { opinion.textContent = (await call('opinion')).text }
      catch (err) { if (err.rest) throw err; opinion.textContent = err.message }
    })
    const link = el(actions, 'a', '打开'+(view.itemLabel || '原页')+' ↗')
    link.href = item.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    if (!allowDrafts) return card

    const key = platform + '/' + item.id
    const saved = drafts.get(key) || { before: '', after: '' }
    const editor = el(body, 'details')
    editor.className = 'sw-draft'
    editor.open = Boolean(saved.after)
    el(editor, 'summary', saved.after ? '继续编辑发言草稿' : '写发言草稿')
    const draft = el(editor, 'textarea')
    draft.placeholder = '写一条发言草稿…'
    draft.setAttribute('aria-label', '发言草稿')
    draft.maxLength = 2000
    draft.value = saved.after
    draft.oninput = () => {
      saved.after = draft.value
      if (draft.value) drafts.set(key, saved)
      else drafts.delete(key)
    }
    const editing = el(editor, 'div')
    editing.className = 'sw-actions'
    actionButton(editing, '生成发言草稿', async () => {
      if (draft.value && !window.confirm('用新草稿替换当前文字？')) return
      draft.readOnly = true
      result.textContent = '正在生成草稿…'
      try {
        saved.before = (await call('draft')).text.slice(0, draft.maxLength)
        draft.value = saved.before
        draft.oninput()
        result.textContent = '草稿可编辑，发布请到原页确认。'
      } finally { draft.readOnly = false }
    })
    actionButton(editing, '复制草稿', async () => {
      if (!draft.value.trim()) { draft.focus(); return }
      try {
        await navigator.clipboard.writeText(draft.value)
        result.textContent = '草稿已复制，可到原页粘贴并发送。'
      } catch {
        draft.focus()
        draft.select()
        result.textContent = '请复制已选中的草稿。'
      }
    })
    const review = el(editor, 'div')
    review.className = 'sw-review'
    review.hidden = true
    const rule = el(el(review, 'label', '本平台的表达偏好'), 'textarea')
    rule.maxLength = 180
    actionButton(editing, '记住这次改法', async () => {
      if (!saved.before || !draft.value.trim() || saved.before.trim() === draft.value.trim()) {
        result.textContent = '先生成一条草稿，再按你的习惯修改。'
        return
      }
      review.hidden = true
      result.textContent = '正在提炼改法…'
      rule.value = (await call('suggest', { before: saved.before, after: draft.value })).text.slice(0, 180)
      review.hidden = false
      rule.focus()
      result.textContent = '请确认或修改提炼出的表达偏好。'
    })
    const reviewActions = el(review, 'div')
    reviewActions.className = 'sw-actions'
    actionButton(reviewActions, '保存这条偏好', async () => {
      if (!rule.value.trim()) { rule.focus(); return }
      await settingsRequest('/dsh-whale/social-settings.json', { action: 'remember', platform, source: item.title, rule: rule.value.trim() }, signal)
      review.hidden = true
      result.textContent = '已记住，可在「人格与记忆」中撤销。'
    })
    button(reviewActions, '取消', () => { review.hidden = true; result.textContent = '已取消保存' })
    return card
  }

  // Keep open cards (including edits, summaries and text selection) in place.
  // Apply the latest host result as soon as the reader folds the last card.
  let latest, displayed, loaded = false
  function render() {
    if (rest || !latest || list.querySelector(':scope > details[open]')) return
    const signature = JSON.stringify([latest.items, latest.drafts])
    if (signature !== displayed) {
      const focused = document.activeElement?.closest('summary')
      const focusedId = focused?.parentElement.dataset.itemId
      const cards = latest.items.map(item => {
        const card = cardFor(item, latest.drafts !== false)
        card.dataset.itemId = item.id
        return card
      })
      list.replaceChildren(...cards)
      if (focusedId) cards.find(card => card.dataset.itemId === focusedId)?.querySelector('summary').focus({ preventScroll: true })
      displayed = signature
    }
    const time = latest.updatedAt && new Date(latest.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    status.textContent = latest.items.length ? [latest.items.length + ' 条' + (view.itemLabel || '内容'), time && (time + ' 更新')].filter(Boolean).join(' · ') : '平台暂未返回条目。'
  }
  list.addEventListener('toggle', render, true)
  let loading = false
  async function sync() {
    if (loading || signal.aborted) return
    loading = true
    try {
      const data = await settingsRequest(endpoint + (loaded && !rest ? '&snapshot=1' : ''), null, signal)
      if (signal.aborted) return
      if (rest) clearRest()
      if (!Array.isArray(data.items)) { loaded = false; return }
      latest = data
      displayReadingTags(likes,data.likes || [])
      loaded = true
      render()
    } catch (err) {
      if (!signal.aborted) {
        if (err.rest) showRest(err.rest)
        else { clearRest(); status.textContent=err.message }
      }
    }
    finally { loading = false }
  }
  dialog.addEventListener('close', () => { controller.abort(); dialog.remove() }, { once: true })
  show()
  sync()
  watchSnapshots(sync, signal)
  document.addEventListener('dsh-whale:presence-changed',sync,{signal})
}
