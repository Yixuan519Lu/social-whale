import fs from 'node:fs'
import path from 'node:path'
import { beijingDay } from './accounting.mjs'

// Sound preferences and accounting used the same file in released versions.
// Both consumers update that file through the same reader and atomic writer.
export const defaultModelId='deepseek'
export function widgetSettingsStore(DSH_HOME,DATA_CANDIDATES_TAIL) {
  // Usage ledger file (小鲸鱼记账 mode): same policy as the size file.
  const USAGE_FILE_CANDIDATES = [
    path.join(DSH_HOME, '.dshw-usage.json'),
    path.join(DSH_HOME, 'profiles', 'web', '.dshw-usage.json'),
    DATA_CANDIDATES_TAIL[0] + '.dshw-usage.json',
    DATA_CANDIDATES_TAIL[1] + '.dshw-usage.json',
  ]
  // Windows indexers can briefly hold a just-written file. Retry sharing
  // conflicts; never treat an unreadable existing ledger as an empty ledger.
  function ledgerIo(operation) {
    for (let attempt = 0; ; attempt++) {
      try { return operation() } catch (err) {
        if (attempt >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1))
      }
    }
  }
  // 账本无法解析时先备份原文件，再建立空账本。
  function freshUsageLedger() {
    return { date: beijingDay(), lastBalance: null, todayUsage: 0, history: {} }
  }
  function ledgerBackupCorrupt(p, why) {
    try {
      const bak = p + '.corrupt-' + Date.now() + '.bak'
      ledgerIo(() => fs.renameSync(p, bak))
      console.error('[whale-ledger] 账本损坏（' + why + '）→ 已备份为 ' + bak + '，并用默认结构重建（原文件未删除）')
    } catch (err) {
      console.error('[whale-ledger] 账本损坏（' + why + '）且备份失败：', (err && err.code) || (err && err.message))
    }
  }
  function readUsageLedger() {
    for (const p of USAGE_FILE_CANDIDATES) {
      let raw = null
      try {
        raw = ledgerIo(() => fs.readFileSync(p, 'utf8'))
      } catch (err) {
        if (err.code === 'ENOENT') continue // 该候选路径没有文件：试下一个（正常情况）
        ledgerBackupCorrupt(p, (err && err.code) || 'read-error')
        return freshUsageLedger()
      }
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && typeof parsed.date === 'string') return parsed
        ledgerBackupCorrupt(p, 'bad-structure')
        return freshUsageLedger()
      } catch (err) {
        ledgerBackupCorrupt(p, 'bad-json')
        return freshUsageLedger()
      }
    }
    return freshUsageLedger()
  }
  function writeUsageLedger(led) {
    const body = JSON.stringify(led)
    for (const p of USAGE_FILE_CANDIDATES) {
      const temp = p + '.tmp-' + process.pid
      try {
        if (fs.existsSync(p)) {
          const existing = JSON.parse(ledgerIo(() => fs.readFileSync(p, 'utf8')))
          if (!existing.accounting || existing.accounting.version !== 1) {
            try { ledgerIo(() => fs.copyFileSync(p, p + '.before-recharge-fix.bak', fs.constants.COPYFILE_EXCL)) }
            catch (err) { if (err.code !== 'EEXIST') throw err }
          }
        }
        ledgerIo(() => fs.writeFileSync(temp, body, 'utf8'))
        ledgerIo(() => fs.renameSync(temp, p))
        return true
      } catch (err) {
        try { if (fs.existsSync(temp)) fs.unlinkSync(temp) } catch (cleanupErr) {}
        if (err.code !== 'ENOENT') console.error('[whale-ledger] 账本保存失败:', err.code || err.message)
      }
    }
    return false
  }

  function preferences({listModels=()=>[],modelUsage=()=>null}={}) {
    // 用量与音效设置共用账本的 settings 字段。
    function waitDefaultLines(kind) {
      // 默认等待提示包含会话名和一行提示文字。
      const isApproval = kind === 'approval'
      return [
        { type: 'session', size: 10, bold: true, tpl: '[ {session} ]', len: 5, rgb: 'champagne', color: '' },
        { type: 'text', text: isApproval ? '正在等待老大授权' : '正在等待老大回答', size: 7, bold: true, bgRgb: '', bg: '', rgb: 'indigo', color: '' },
      ]
    }
    function soundEventsDefaults() {
      return {
        // 按压音效（按压 + 松开）：音量与音效组仍在 .dshw-size.json（vol / soundSet），
        // 这里只占位，便于面板把四个事件写成同一结构。
        press: { vol: 1 },
        // turnCost 的播放开关取自 taskEnd.on，音量取自事件配置。
        turnCost: { vol: 1, volSet: false, bubbleOn: true },
        // 提问和授权分别使用内置的 ask_a 和 approve_a 音效。
        question: { on: true, soundOn: false, sel: 'frag:ask_a', vol: 1, autoClose: true, ttlSec: 180, bubbleOn: true, lines: waitDefaultLines('question') },
        approval: { on: true, soundOn: false, sel: 'frag:approve_a', vol: 1, autoClose: true, ttlSec: 180, bubbleOn: true, lines: waitDefaultLines('approval') },
      }
    }
    function usageSettingsDefaults() {
      return {        // 默认启用任务结束音。
        taskEnd: { on: true, sel: 'frag:cost_a' },
        // subagent.mute 为 true 时抑制子会话完成提示。
        subagent: { mute: true },
        // wait.charClose 控制点按角色能否收起等待提示。
        wait: { charClose: false },
        // 四个事件的音效/自动关闭/冒泡配置（面板「全局音效设置」）
        events: soundEventsDefaults(),
        // 默认固化自开发环境当前 usage.json 设置(全新安装即此体验)
        // ⚠️ 这里的 alert / budget / turnCost 内容与前端 whale-widget.js 的
        //    usageRemindDefaultLines() / usageTurnCostDefaultLines() **必须逐字段一致**
        //    (host = 新用户默认内容；前端 = 编辑器里「恢复默认」的目标内容)。改一处必须同步另一处。
        alert: {
          on: true, below: 5,
          msg: '余额预警:当前余额已低于设定值 {below}',
          lines: [
            { type: 'text', text: '老大~你的DS余额', size: 5, bold: true },
            { type: 'text', text: '已经不足', size: 5, bold: true, row: 2 },
            { type: 'text', text: '¥{below}', size: 5, bold: true, rgb: 'rouge', color: '', bgRgb: '', bg: '', row: 2 },
            { type: 'text', text: '啦~', size: 5, bold: true, row: 2 },
            { type: 'image', imgId: 'bimg_money1', size: 6, imgScale: 0.4 },
            { type: 'link', text: '>> 喂 点 米 <<', url: 'https://platform.deepseek.com/top_up', size: 1, color: '#ffffff', rgb: '', bgRgb: 'indigo', bg: '', bold: true, ul: false },
          ],
          autoClose: false, ttlSec: 6,
        },
        budget: {
          on: true, amount: 10,
          msg: '今日已用已达预算 ¥{amount}',
          lines: [
            { type: 'text', text: '老大，今天花销已经超过', size: 6, bold: true, row: 1 },
            { type: 'text', text: '¥{amount}', size: 7, bold: true, row: 1, rgb: 'rouge', color: '', italic: false, bgRgb: '', bg: '' },
            { type: 'text', text: '啦，再花要变成穷光蛋啦...', size: 6, bold: true, row: 1 },
          ],
          autoClose: false, ttlSec: 6,
        },
        // 每轮消耗提示内容(自定义提示窗口):与预警/预算同一套模块化内容,{cost} = 本轮消耗金额。
        // 内容 = 冻结的当前生效快照(与前端 usageTurnCostDefaultLines() 一致)；
        // 开关/自动关闭秒数仍存 .dshw-size.json(不迁移),这里只放内容。
        turnCost: {
          lines: [
            { type: 'text', text: '上一轮对话消耗:', size: 8, bold: true },
            { type: 'text', text: '¥ {cost}', size: 24, bold: true, color: '#e0433f' },
            { type: 'today', size: 2, tpl: '今日已用 {expense_ds}', bold: false, rgb: '', color: '#ffffff', bgRgb: 'indigo', bg: '' },
          ],
        },
      }
    }
    function readUsageSettings() {
      const led = readUsageLedger()
      const d = usageSettingsDefaults()
      const s = led && led.settings && typeof led.settings === 'object' ? led.settings : {}
      if (s.taskEnd && typeof s.taskEnd === 'object') d.taskEnd = Object.assign({}, d.taskEnd, s.taskEnd)
      if (s.alert && typeof s.alert === 'object') d.alert = Object.assign({}, d.alert, s.alert)
      if (s.budget && typeof s.budget === 'object') d.budget = Object.assign({}, d.budget, s.budget)
      if (s.turnCost && typeof s.turnCost === 'object') d.turnCost = Object.assign({}, d.turnCost, s.turnCost)
      // 显式读回 charClose，以便浏览器重开时恢复状态。
      if (s.wait && typeof s.wait === 'object') d.wait = Object.assign({}, d.wait, { charClose: !!s.wait.charClose })
      // 缺少 subagent.mute 的存档使用默认值。
      if (s.subagent && typeof s.subagent === 'object') d.subagent = Object.assign({}, d.subagent, { mute: s.subagent.mute !== false })
      // 逐个事件合并设置，缺失字段沿用默认值。
      if (s.events && typeof s.events === 'object') {
        for (const k of Object.keys(d.events)) {
          if (s.events[k] && typeof s.events[k] === 'object') d.events[k] = Object.assign({}, d.events[k], s.events[k])
        }
        // 消耗提示的停留时间以 .dshw-size.json 的 turnCostCloseMs 为准。
        if (d.events.turnCost) { delete d.events.turnCost.autoClose; delete d.events.turnCost.ttlSec }
      }      // 每个模型各自的提醒/预算：内置 DeepSeek 沿用顶层 alert/budget（旧配置零迁移）
      const byModel = s.models && typeof s.models === 'object' ? s.models : {}
      // 手动额度默认值：资源包/订阅制厂商没有额度接口时，总量与已用由用户在面板里手填
      const qDef = () => ({ on: false, mode: 'auto', total: 0, unit: 'tokens', used: 0, reset: 'none', baseAt: 0 })
      d.models = { [defaultModelId]: { alert: d.alert, budget: d.budget, quota: Object.assign(qDef(), (byModel[defaultModelId] && byModel[defaultModelId].quota) || {}) } }
      for (const m of listModels()) {
        if (!m || !m.id || m.id === defaultModelId) continue
        const st = byModel[m.id] && typeof byModel[m.id] === 'object' ? byModel[m.id] : {}
        d.models[m.id] = {
          alert: Object.assign({}, usageSettingsDefaults().alert, st.alert || {}),
          budget: Object.assign({}, usageSettingsDefaults().budget, st.budget || {}),
          quota: Object.assign(qDef(), st.quota || {}),
        }
      }
      return d
    }
    function writeUsageSettings(patch) {
      const led = readUsageLedger()
      led.settings = led.settings && typeof led.settings === 'object' ? led.settings : {}
      const p = patch || {}
      if (p.taskEnd && typeof p.taskEnd === 'object') led.settings.taskEnd = Object.assign({}, led.settings.taskEnd || {}, p.taskEnd)
      if (p.alert && typeof p.alert === 'object') led.settings.alert = Object.assign({}, led.settings.alert || {}, p.alert)
      if (p.budget && typeof p.budget === 'object') led.settings.budget = Object.assign({}, led.settings.budget || {}, p.budget)
      // 每轮消耗提示内容(自定义提示窗口)
      if (p.turnCost && typeof p.turnCost === 'object') led.settings.turnCost = Object.assign({}, led.settings.turnCost || {}, p.turnCost)
      // 持久化点按角色关闭等待提示的开关。
      if (p.wait && typeof p.wait === 'object') led.settings.wait = Object.assign({}, led.settings.wait || {}, p.wait)
      // 合并 subagent.mute，保留未提交的子项。
      if (p.subagent && typeof p.subagent === 'object') {
        led.settings.subagent = Object.assign({}, led.settings.subagent || {}, { mute: p.subagent.mute !== false })
      }
      // 按事件合并局部补丁。
      if (p.events && typeof p.events === 'object') {
        led.settings.events = led.settings.events && typeof led.settings.events === 'object' ? led.settings.events : {}
        for (const k of Object.keys(p.events)) {
          if (!p.events[k] || typeof p.events[k] !== 'object') continue
          led.settings.events[k] = Object.assign({}, led.settings.events[k] || {}, p.events[k])
        }
        // 忽略旧存档中重复的消耗提示停留时间。
        const tcEv = led.settings.events.turnCost
        if (tcEv && typeof tcEv === 'object') { delete tcEv.autoClose; delete tcEv.ttlSec }
      }
      // 「恢复默认」：只重置音效/提示类键（不动外观、位置、账本、角色与泡泡自定义）
      if (p.resetEvents === true) {
        led.settings.events = soundEventsDefaults()
        // 恢复默认同时重置等待提示的关闭方式。
        led.settings.wait = { charClose: false }
        // 声音重置后，宿主与面板的默认选择须一致。
        led.settings.taskEnd = { on: true, sel: 'frag:cost_a' }
      }      // 按模型保存提醒/预算：{ modelId, alert?, budget? }
      if (p.modelSettings && p.modelSettings.id) {
        const mid = String(p.modelSettings.id)
        led.settings.models = led.settings.models && typeof led.settings.models === 'object' ? led.settings.models : {}
        const cur = led.settings.models[mid] && typeof led.settings.models[mid] === 'object' ? led.settings.models[mid] : {}
        if (p.modelSettings.alert && typeof p.modelSettings.alert === 'object') cur.alert = Object.assign({}, cur.alert || {}, p.modelSettings.alert)
        if (p.modelSettings.budget && typeof p.modelSettings.budget === 'object') cur.budget = Object.assign({}, cur.budget || {}, p.modelSettings.budget)
        // 手动额度：整体覆盖（总量/单位/已用/重置周期/统计模式/开关）
        if (p.modelSettings.quota && typeof p.modelSettings.quota === 'object') {
          const q = Object.assign({}, p.modelSettings.quota)
          const wantReset = !!q.resetBase
          delete q.resetBase
          // 「重置基准」：把累计 token 的基准点设为当前值 → 已用从 0 重新计
          if (wantReset) {
            const u = modelUsage(mid)
            q.baseAt = Number(u && u.tokensTotal) || 0
          }
          cur.quota = Object.assign({}, cur.quota || {}, q)
        }
        led.settings.models[mid] = cur
        // 内置 DeepSeek：同步回写顶层字段，旧读取方（泡泡提醒）不受影响
        if (mid === defaultModelId) {
          if (cur.alert) led.settings.alert = cur.alert
          if (cur.budget) led.settings.budget = cur.budget
        }
      }
      if (!writeUsageLedger(led)) return { ok: false, error: '保存失败' }
      return { ok: true, settings: readUsageSettings() }
    }
    return {readUsageSettings,writeUsageSettings}
  }
  return {files:USAGE_FILE_CANDIDATES,readUsageLedger,writeUsageLedger,preferences}
}
