#!/usr/bin/env node
// 检查挂件设置是否有实际消费方。排除面板写入和渲染代码，再核对指定消费函数。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 允许"有键无运行时读取方"的白名单（每条都要写清理由；新增必须同时更新这里与注释）
const ALLOW = {
  'events.press.vol': '按压事件保留统一字段，音量由 .dshw-size.json 管理。',
  'events.question.autoClose': '兼容既有设置，等待提问时由宿主状态决定提示的显示时长。',
  'events.question.ttlSec': '兼容既有设置，提示随宿主等待状态关闭。',
  'events.approval.autoClose': '兼容既有设置，提示随宿主等待状态关闭。',
  'events.approval.ttlSec': '兼容既有设置，提示随宿主等待状态关闭。',
}
// 只写/只显示的区域：这些函数里的出现**不算**"运行时读取方"
const WRITE_ONLY_FUNCS = [
  'soundEventsDefaults', 'usageSettingsDefaults', 'soundEventDefaults', 'soundEventCfg', 'soundEventOut',
  'readUsageSettings', 'writeUsageSettings', 'eventsPayload', 'mergeEventsLocal',
  'openSoundSettingsPanel', 'usageAlertBudgetEditor', 'applyTaskEndLocal', 'refreshSummaries',
]

// 找函数体：⚠️ 宿主文件里的函数是**缩进**的（在插件闭包内），不能要求行首无空格；
//   结束条件是"缩进 <= 声明缩进 且 trim 后为 `}`"，与两个文件的既有风格一致。
const funcSpan = (text, name) => {
  const W = text.split('\n')
  const i = W.findIndex((l) => new RegExp('^\\s*function ' + name + '\\s*\\(').test(l))
  if (i < 0) return null
  const indent = W[i].match(/^\s*/)[0].length
  for (let k = i + 1; k < W.length; k++) {
    const t = W[k].trim()
    if (t === '}' && W[k].match(/^\s*/)[0].length <= indent) return { start: i, end: k }
  }
  return { start: i, end: W.length - 1 }
}
const stripFunc = (text, name) => {
  const s = funcSpan(text, name)
  if (!s) return text
  const W = text.split('\n')
  return W.map((l, k) => (k >= s.start && k <= s.end ? '' : l)).join('\n')
}
// 抽键前先把字符串字面量内容抹掉，否则 `sel: 'frag:end_a'` 里的 `frag:` 会被当成键
const blankStrings = (s) => s.replace(/'[^'\n]*'/g, "''").replace(/"[^"\n]*"/g, '""')
// 从对象字面量里抽键（brace-aware）：返回 { kind: [keys] }
const keysOfObjectLiteral = (text, funcName, nested = true) => {
  const s = funcSpan(text, funcName)
  if (!s) return {}
  const W = text.split('\n')
  const body = blankStrings(W.slice(s.start, s.end + 1).join('\n'))
  const at = body.indexOf('return {')
  if (at < 0) return {}
  let depth = 0, out = {}, cur = null
  for (let k = at + 7; k < body.length; k++) {
    const ch = body[k]
    if (ch === '{') { depth++; continue }
    if (ch === '}') { depth--; if (depth === 0) break; cur = null; continue }
    if (ch !== ':') continue
    const before = body.slice(Math.max(0, k - 60), k)
    // 键名必须是"对象成员"位置：前面紧跟 { , 或换行（允许缩进），否则可能是三元/字符串里的冒号
    if (!/(^|[{,\n])\s*[A-Za-z_$][\w$]*\s*$/.test(before)) continue
    const m = before.match(/([A-Za-z_$][\w$]*)\s*$/)
    if (!m) continue
    if (depth === 1) { cur = m[1]; if (!(cur in out)) out[cur] = nested ? [] : null }
    else if (depth === 2 && nested && cur && Array.isArray(out[cur])) out[cur].push(m[1])
  }
  return out
}
function readHost(file) {
  const root=path.dirname(file)
  return [file,...['runtime/ledger.mjs','widget-settings-store.mjs'].map(p=>path.join(root,p)).filter(p=>fs.existsSync(p))].map(source=>fs.readFileSync(source,'utf8')).join('\n')
}
export function audit({ clientPath, hostPath }) {
  const client = fs.readFileSync(clientPath, 'utf8')
  const host = readHost(hostPath)
  // —— 抽键 ——
  const events = keysOfObjectLiteral(host, 'soundEventsDefaults')  // { press: [...], turnCost: [...] }
  const top = keysOfObjectLiteral(host, 'usageSettingsDefaults', false) // { taskEnd: null, events: null, wait: null, ... }
  const keys = []
  for (const [kind, ks] of Object.entries(events)) {
    for (const k of ks) keys.push({ key: k, id: 'events.' + kind + '.' + k })
    if (!ks.length) keys.push({ key: kind, id: 'events.' + kind })
  }
  // taskEnd / wait 这类顶层对象：把内层键也展开（先抹掉字符串，避免把 `'frag:end_a'` 里的东西当键）
  for (const name of ['taskEnd', 'wait']) {
    const m = blankStrings(host).match(new RegExp(name + ':\\s*\\{([^}]*)\\}'))
    if (!m) continue
    for (const km of m[1].trim().matchAll(/(?:^|[{,]\s*)([A-Za-z_$][\w$]*)\s*:/g)) keys.push({ key: km[1], id: name + '.' + km[1] })
  }
  // —— 剔除只写/只显示区域（并剥掉注释/字符串：注释里提一句键名不算"有人读"）——
  let runtime = client
  let runtimeHost = host
  for (const f of WRITE_ONLY_FUNCS) { runtime = stripFunc(runtime, f); runtimeHost = stripFunc(runtimeHost, f) }
  const both = stripCommentsAndStrings(runtime + '\n' + runtimeHost)
  // —— 判定（读点数按**键名**统计；行按 (kind,key) 逐条列出，便于白名单精确到路径）——
  const rows = []
  const dead = []
  const byName = new Map()
  for (const { key, id } of keys) {
    if (!byName.has(key)) {
      const re = new RegExp('\\.' + key + '\\b|\\[\\s*[\'"]' + key + '[\'"]\\s*\\]')
      byName.set(key, (both.match(re) || []).length)
    }
    const n = byName.get(key)
    const allow = ALLOW[id] || null
    rows.push({ key, id, hits: n, allow })
    if (n === 0 && !allow) dead.push({ key, id })
  }
  return { rows, dead, keys }
}
// 逐事件核对指定的消费函数，防止不同事件的同名字段互相掩盖。
const EXPECT_CONSUMERS = {
  'events.turnCost.vol': ['soundVolumeOf'],
  'events.turnCost.volSet': ['soundVolumeOf'],
  'events.turnCost.bubbleOn': ['showCostBubble'],
  'events.question.on': ['pollWaitState'],
  'events.question.sel': ['pollWaitState'],
  'events.question.soundOn': ['pollWaitState'],
  'events.question.vol': ['playBindingSound'],
  'events.question.bubbleOn': ['showWaitBubble'],
  'events.question.lines': ['usageWaitLinesOf'],
  'events.approval.on': ['pollWaitState'],
  'events.approval.sel': ['pollWaitState'],
  'events.approval.soundOn': ['pollWaitState'],
  'events.approval.vol': ['playBindingSound'],
  'events.approval.bubbleOn': ['showWaitBubble'],
  'events.approval.lines': ['usageWaitLinesOf'],
  'wait.charClose': ['waitCharCloseOn'],
  'taskEnd.on': ['playTaskEndSound'],
  'taskEnd.sel': ['playTaskEndSound'],
  // 占位 / 遗留（第一层已白名单，这里显式声明"没有消费方是已知的"）
  'events.press.vol': [],
  'events.question.autoClose': [],
  'events.question.ttlSec': [],
  'events.approval.autoClose': [],
  'events.approval.ttlSec': [],
}
const contractCheck = ({ clientPath, hostPath, keys }) => {
  const files = [fs.readFileSync(clientPath, 'utf8'), readHost(hostPath)]
  const problems = []
  for (const { id } of keys) {
    const want = EXPECT_CONSUMERS[id]
    if (!want) { problems.push(id + '：**没有在 EXPECT_CONSUMERS 里登记消费方**（新增设置键必须登记验收点）'); continue }
    for (const fn of want) {
      let span = null
      for (const f of files) { span = funcSpan(f, fn); if (span) break }
      if (!span) { problems.push(id + ' → 消费方函数 ' + fn + '() 不存在（改名/删除后请同步契约表）'); continue }
      const src = stripCommentsAndStrings(files.find((f) => funcSpan(f, fn)).split('\n').slice(span.start, span.end + 1).join('\n'))
      const re = new RegExp('\\.' + id.split('.').pop() + '\\b|\\[\\s*[\'"]' + id.split('.').pop() + '[\'"]\\s*\\]')
      if (!re.test(src)) problems.push(id + ' → 消费方 ' + fn + '() 里没有读到这个键（**这正是"控件没人读"的 bug 形态**）')
    }
  }
  return problems
}

const stripCommentsAndStrings = s => s.replace(
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g,
  ' ',
)

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const root = path.resolve(here, '..')
  const clientPath = process.env.WHALE_CLIENT || path.join(root, 'assets', 'whale-widget.js')
  const hostPath = process.env.WHALE_HOST || path.join(root, 'lib', 'index.js')
  console.log('死键初筛（控件有值 / 没有消费方）\n  前端: ' + clientPath + '\n  宿主: ' + hostPath + '\n')
  const { rows, dead, keys } = audit({ clientPath, hostPath })
  console.log('  键'.padEnd(34) + '运行时属性读点   备注')
  for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) {
    console.log('  ' + r.id.padEnd(32) + String(r.hits).padStart(8) + '   ' + (r.allow ? '白名单: ' + r.allow.slice(0, 60) : (r.hits ? 'ok' : '**可疑死键**')))
  }
  const problems = contractCheck({ clientPath, hostPath, keys })
  console.log('\n  契约表（kind 级：每个键必须由指定函数消费）: ' + (problems.length ? '✘ ' + problems.length + ' 项不合格' : '✔ 全部合格（' + keys.filter((k) => EXPECT_CONSUMERS[k.id]).length + ' 条）'))
  for (const p of problems) console.log('   · ' + p)
  if (dead.length) {
    console.log('\n✘ 第一层：发现 ' + dead.length + ' 个可疑死键（只被写入/显示、运行时不读取）：')
    for (const d of dead) console.log('   · ' + d.id)
  }
  if (dead.length || problems.length) {
    console.log('\n  处理方式：① 接上消费方（首选）；② 确认是占位/遗留 ⇒ 在 ALLOW 里登记并写清理由；③ 新增键 ⇒ 到 EXPECT_CONSUMERS 登记。')
    process.exit(1)
  }
  console.log('\n✔ 两层都通过：① 所有设置键在运行时都有属性读点；② 每个键的指定消费方确实读到了它')
}
