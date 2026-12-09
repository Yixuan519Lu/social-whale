import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import dns from 'node:dns'
import { fileURLToPath } from 'node:url'
import { localDiagnostics, updateChecker } from './whale-diagnostics.mjs'
import manifest from '../package.json' with { type: 'json' }
import { socialHandler, feedReader } from './social.mjs'
import { activityStore, activityRunner } from './social-activity.mjs'
import { replyGenerator } from './social-messages.mjs'
import { profileStore } from './whale-profile.mjs'
import { dailySignature } from './whale-signature.mjs'
import { actionRequest } from './whale-actions.mjs'
import { readingCleanup } from './reading-cleanup.mjs'
import { dailyInterestReview } from './interest-learning.mjs'
import { widgetSettingsStore } from './widget-settings-store.mjs'
import { startPluginServices, bindChannels, installWidgetServices } from './plugin-runtime.mjs'
import { plugins, enabled as pluginEnabled } from './whale-plugins.mjs'
import { connections, settingsHandler } from './whale-connections.mjs'

// Node 的 fetch(undici) 可能优先 IPv6：个别域名(如 open.bigmodel.cn)有 AAAA 记录但本机 IPv6 不通，
// 会直接报 "fetch failed"（curl 会自动回退 IPv4，所以看起来正常）。统一改为 IPv4 优先。
try { dns.setDefaultResultOrder('ipv4first') } catch (err) {}

// Package root: lib/index.js -> package root. Keeps the bundle relocatable
// when installed as a normal DSH npm plugin (node_modules or a local link).
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// DSH home: used for the widget memory/role/audio files, since node_modules may
// be read-only or cleaned on update.
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')

// Whale image: package-relative first (ship DSniang1/DSniang02.png in assets/),
// legacy absolute paths as fallback.
const IMAGE_CANDIDATES = [
  path.join(PACKAGE_ROOT, 'assets', 'DSniang1.png'),
  path.join(PACKAGE_ROOT, 'assets', 'DSniang02.png'),
]
// 角色元数据保存在可写的角色库目录。
const DATA_CANDIDATES_TAIL = [
]
const BUILD_VERSION = manifest.version
const VERSION_LABEL = manifest.version
// 角色库优先使用 DSH_HOME，以便不同客户端共用同一份资源。
const ROLE_DIR_CANDIDATES = [
  path.join(DSH_HOME, 'whale-roles'),
  path.join(DSH_HOME, 'profiles', 'web', 'whale-roles'),
  DATA_CANDIDATES_TAIL[0] + 'whale-roles/',
  DATA_CANDIDATES_TAIL[1] + 'whale-roles/',
]
const ROLE_INDEX_NAME = 'roles.json'
const ROLE_DEFAULT_ID = 'default'
const BUILTIN_ROLES = new Map([
  [ROLE_DEFAULT_ID, { name: '小鲸鱼' }],
  ['whale-window', { name: '挤出窗口', image: 'window-whale.png' }],
  ['whale-portrait', { name: '鲸鱼娘大头照', image: 'whale-portrait.png' }],
])
// 自定义音频片段存放目录（每个片段一个 <id>.wav + audio.json 索引）
const AUDIO_DIR_CANDIDATES = [
  path.join(DSH_HOME, 'whale-audio'),
  path.join(DSH_HOME, 'profiles', 'web', 'whale-audio'),
  DATA_CANDIDATES_TAIL[0] + 'whale-audio/',
  DATA_CANDIDATES_TAIL[1] + 'whale-audio/',
]
const AUDIO_INDEX_NAME = 'audio.json'
// 内置预设音效组（不可删、不可改），对应 assets 里的 Ya/D 系列
const PRESET_GROUPS = {
  duck: { id: 'duck', name: '小黄鸭', press: 'ya1', release: 'ya2', preset: true },
  fx1: { id: 'fx1', name: '音效1', press: 'd1', release: 'd2', preset: true },
}
// 内置预设片段（不可删）：传统 4 个映射到 SOUND_SETS 的 mp3，exp_orb / end_a 映射到随包发布的 wav。
// mime 必须与文件字节一致（音频路由按它下发 Content-Type，不匹配会导致解码/听感异常）。
const PRESET_FRAGMENTS = {
  ya1: { id: 'ya1', name: '小黄鸭·按下', preset: true, mime: 'audio/mpeg' },
  ya2: { id: 'ya2', name: '小黄鸭·松开', preset: true, mime: 'audio/mpeg' },
  d1: { id: 'd1', name: '音效1·按下', preset: true, mime: 'audio/mpeg' },
  d2: { id: 'd2', name: '音效1·松开', preset: true, mime: 'audio/mpeg' },
  // 任务结束音的内置默认音效(随包资源,用户库缺失时回退内置文件)
  exp_orb: { id: 'exp_orb', name: 'Minecraft·经验球', preset: true, mime: 'audio/wav' },
  // 任务结束音 A(随包资源):原为用户音效库里的自导入片段，现作为内置预设随包发布。
  // 显示名与用户库里同名片段一致时，前端下拉按显示名去重（内置与前端的同名条目只出现一条）。
  end_a: { id: 'end_a', name: 'A', preset: true, mime: 'audio/wav' },
  // 任务结束、提问和授权音效随安装包分发。
  cost_a: { id: 'cost_a', name: '每轮消耗·默认', preset: true, mime: 'audio/wav' },
  ask_a: { id: 'ask_a', name: '提问·默认', preset: true, mime: 'audio/wav' },
  approve_a: { id: 'approve_a', name: '授权·默认', preset: true, mime: 'audio/wav' },
}
// 内置片段的音频文件：包内 assets 优先，开发环境回退到 skin 目录
const BUILTIN_FRAGMENT_FILES = {
  exp_orb: [
    path.join(PACKAGE_ROOT, 'assets', 'minecraft-exp-orb.wav'),
  ],
  // 任务结束音 A：随包发布 assets/task-end-a.wav（1.81s / 48kHz / 立体声 / 16bit PCM）
  end_a: [
    path.join(PACKAGE_ROOT, 'assets', 'task-end-a.wav'),
  ],
  // 从安装包和本地资源目录查找内置音效。
  cost_a: [
    path.join(PACKAGE_ROOT, 'assets', 'cost-default.wav'),
  ],
  ask_a: [
    path.join(PACKAGE_ROOT, 'assets', 'ask-default.wav'),
  ],
  approve_a: [
    path.join(PACKAGE_ROOT, 'assets', 'approve-default.wav'),
  ],
}

// 用户配置优先从 DSH_HOME 读取。
const SIZE_FILE_CANDIDATES = [
  path.join(DSH_HOME, '.dshw-size.json'),
  path.join(DSH_HOME, 'profiles', 'web', '.dshw-size.json'),
  DATA_CANDIDATES_TAIL[0] + '.dshw-size.json',
  DATA_CANDIDATES_TAIL[1] + '.dshw-size.json',
]
// Sound assets: package-relative first (ship Ya1/Ya2/D1/D2.mp3 in assets/),
// legacy absolute paths as fallback.
const BUBBLE_FILE_CANDIDATES = [
  // 目录列表始终保留 DSH_HOME 下的候选路径。
  path.join(DSH_HOME, '.dshw-bubble.json'),
  path.join(DSH_HOME, 'profiles', 'web', '.dshw-bubble.json'),
  DATA_CANDIDATES_TAIL[0] + '.dshw-bubble.json',
  DATA_CANDIDATES_TAIL[1] + '.dshw-bubble.json',
]
// 泡泡图库(独立于角色图库):图片文件目录 + 索引
const BUBBLE_IMG_DIR_CANDIDATES = [
  // 泡泡图片目录至少保留一个本地候选路径。
  path.join(DSH_HOME, 'whale-bubble-imgs'),
  path.join(DSH_HOME, 'profiles', 'web', 'whale-bubble-imgs'),
  DATA_CANDIDATES_TAIL[0] + 'whale-bubble-imgs/',
  DATA_CANDIDATES_TAIL[1] + 'whale-bubble-imgs/',
]
const BUBBLE_IMG_INDEX_NAME = 'bubble-imgs.json'
// 内置默认泡泡图(语义 id → assets 文件):面板常驻可选;全新安装无用户图库时
// bubble-img.png 从内置清单回退加载。文件同时位于 package assets/ 与开发回退目录。
const DEFAULT_BUBBLE_IMGS = [
  { id: 'bimg_petpet', name: 'petpet', file: 'bubble-petpet.gif', format: 'gif' },
  { id: 'bimg_money1', name: 'money1', file: 'bubble-money1.gif', format: 'gif' },
]
function bubbleImgFileCandidates(file) {
  return [
    path.join(PACKAGE_ROOT, 'assets', file),
  ]
}
function loadBuiltinBubbleImgBytes(def) {
  if (!def || !def.file) return null
  for (const p of bubbleImgFileCandidates(def.file)) {
    try {
      const bytes = fs.readFileSync(p)
      if (bytes && bytes.length > 0) return bytes
    } catch (err) {}
  }
  return null
}
const SOUND_SETS = {
  duck: { press: [path.join(PACKAGE_ROOT, 'assets', 'Ya1.mp3')], release: [path.join(PACKAGE_ROOT, 'assets', 'Ya2.mp3')] },
  fx1: { press: [path.join(PACKAGE_ROOT, 'assets', 'D1.mp3')], release: [path.join(PACKAGE_ROOT, 'assets', 'D2.mp3')] },
}
function soundSetFromUrl(url) {
  try {
    const q = String(url || '').split('?')[1] || ''
    const m = /(?:^|&)set=([^&]+)/.exec(q)
    return m ? decodeURIComponent(m[1]) : ''
  } catch (err) { return '' }
}
const RUA_GIF_CANDIDATES = [
  path.join(PACKAGE_ROOT, 'assets', 'rua.gif'),
]

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
}

// 浏览器端挂件代码已拆分为独立文件 whale-widget.js(与本文件同目录),
// 不再内嵌模板字面量:可直接 node --check / IDE 高亮,改 widget 后硬刷新页面即生效(无需重启 DSH)。
// 每次请求按 mtime 判断是否需要重读,避免常驻缓存导致改了不生效。
const WIDGET_FILE_CANDIDATES = [
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'whale-widget.js'),
  path.join(PACKAGE_ROOT, 'whale-widget.js'),
  path.join(PACKAGE_ROOT, 'assets', 'whale-widget.js'),
]
let widgetJsCache = null // { text, mtimeMs }
function loadWidgetJs() {
  for (const p of WIDGET_FILE_CANDIDATES) {
    try {
      const st = fs.statSync(p)
      if (widgetJsCache && widgetJsCache.mtimeMs === st.mtimeMs) return widgetJsCache.text
      const text = fs.readFileSync(p, 'utf8')
      widgetJsCache = { text, mtimeMs: st.mtimeMs }
      return text
    } catch (err) {}
  }
  return widgetJsCache ? widgetJsCache.text : ''
}

// Electron 客户端通过内联脚本入口加载挂件。
const DESKTOP_WIDGET_ROW_TEXT =
  '(function(){try{var d=document.body||document.head||document.documentElement;if(!d)return;' +
  'var s=document.createElement("script");s.src="/dsh-whale/widget.js";' +
  's.onerror=function(){};d.appendChild(s)}catch(e){}})()'

export default {
  name: 'whale-balance-widget',
  // 连接服务可选，缺失时由宿主的请求校验回退路径处理。
  apply(root) {
    const startedAt = Date.now()
    const rowDisposers = []
    root.effect(() => () => { for (const d of rowDisposers) { try { d() } catch (err) {} } })
    // ① 结构化注入行：桌面端唯一能生效的通道（web 形态另有 tapIndex，两条并存、各自去重）
    rowDisposers.push(root.on('webserver/index-inject', (table) => {
      try {
        if (!Array.isArray(table)) return
        for (const row of table) {
          if (!row) continue
          if (row.kind === 'script-src' && row.src === '/dsh-whale/widget.js') return // 跳过已经注册的入口。
          if (row.kind === 'script' && typeof row.text === 'string'
            && row.text.indexOf('/dsh-whale/widget.js') >= 0) return
        }
        table.push({ kind: 'script', placement: 'body', text: DESKTOP_WIDGET_ROW_TEXT })
      } catch (err) {}
    }))

    root.inject(['webServer', 'credentials', 'connection'], (ctx) => {
    // 优先使用宿主的请求校验；服务不可用时检查回环地址和来源。
    const TRUSTED_AUTHORITIES = String(process.env.DSHW_TRUSTED_HOSTS || '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    // 只接受完整匹配的回环主机名或回环 IP。
    function isLoopbackHostname(hn) {
      const h = String(hn || '').toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
      if (!h) return false
      if (h === 'localhost' || h.endsWith('.localhost')) return true
      if (h === '::1') return true
      const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
      if (!m) return false
      if (Number(m[1]) !== 127) return false
      return [m[2], m[3], m[4]].every((x) => Number(x) <= 255)
    }
    // 允许的请求返回 null，其余返回 HTTP 状态码。
    function selfRejection(req, opts) {
      try {
        const headers = (req && req.headers) || {}
        let hostUrl = null
        try { hostUrl = new URL('http://' + String(headers.host || '')) } catch (err) { return 403 } // 缺 Host / 畸形 → 拒
        const hostname = hostUrl.hostname
        const authority = hostUrl.host
        if (!isLoopbackHostname(hostname)) {
          const listed = TRUSTED_AUTHORITIES.some((e) => (e.indexOf(':') >= 0 ? e === authority.toLowerCase() : e === hostname.toLowerCase()))
          const fenceAvailable = !!(opts && opts.fenceAvailable)
          if (!listed && !fenceAvailable) return 403
        }
        // 下面两条与"信任列表"无关，任何情况下都执行：跨站标记、Origin 与 Host 不同源。
        const site = String(headers['sec-fetch-site'] || '').toLowerCase()
        if (site === 'cross-site') return 403
        const origin = headers.origin
        if (typeof origin === 'string' && origin && origin !== 'null') {
          let originUrl = null
          try { originUrl = new URL(origin) } catch (err) { return 403 }
          if (originUrl.host.toLowerCase() !== authority.toLowerCase()) return 403
        }
        return null
      } catch (err) { return 403 } // 校验器自身出错 → 拒绝（fail-closed）
    }
    function connectionFence() {
      try {
        const conn = ctx.get('connection') || ctx.connection
        return conn && typeof conn.requestRejection === 'function' ? conn : null
      } catch (err) { return null }
    }
    if (!connectionFence()) {
      try {
        console.warn('[whale-balance] 宿主信任栅栏不可用（connection.requestRejection 缺失）：已启用插件自带的回环/同源校验，'
          + '所有路由（含写接口）仍受它保护；若本机 dsh 部署在非回环地址（反代/局域网），请用环境变量 '
          + 'DSHW_TRUSTED_HOSTS 声明允许的 Host（逗号分隔，可带端口）。')
      } catch (err) {}
    }
    // 写接口在读取请求体之前检查回环来源或 DSHW_ADMIN_HOSTS 中配置的可信主机。
    const ADMIN_AUTHORITIES = String(process.env.DSHW_ADMIN_HOSTS || '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
    function writeRejection(req) {
      try {
        const method = String((req && req.method) || 'GET').toUpperCase()
        if (!WRITE_METHODS.has(method)) return null
        const headers = (req && req.headers) || {}
        let hostUrl = null
        try { hostUrl = new URL('http://' + String(headers.host || '')) } catch (err) { return 403 }
        if (isLoopbackHostname(hostUrl.hostname)) return null
        const authority = hostUrl.host.toLowerCase()
        const hostname = hostUrl.hostname.toLowerCase()
        if (ADMIN_AUTHORITIES.some((e) => (e.indexOf(':') >= 0 ? e === authority : e === hostname))) return null
        if (!writeRejection.warned) {
          writeRejection.warned = true
          try {
            console.warn('[whale-balance] 已拒绝一个来自非本机的**写请求**（Host=' + authority + '）。'
              + '自 0.3.15 起，配置与凭据的改动只能在**本机**（回环地址）打开界面进行 —— '
              + '否则任何拿到 Web 会话的人都能把凭据改指向自己的服务器，从而把真实 API key 带走。'
              + '确需远端管理，请用环境变量 DSHW_ADMIN_HOSTS 声明允许的管理主机。')
          } catch (err) {}
        }
        return 403
      } catch (err) { return 403 } // 自身出错 → 拒绝（fail-closed）
    }
    function rejected(req, res) {
      const deny = (code) => {
        try { res.statusCode = code || 403; res.end() } catch (err) {}
        return true
      }
      const conn = connectionFence()
      // 先算栅栏可用性，再自校验：非回环 Host 在"栅栏可用"时交给栅栏判（它知道 --trusted-host）
      const self = selfRejection(req, { fenceAvailable: !!conn })
      if (self !== null) return deny(self)
      // 为路由统一执行写请求检查。
      const write = writeRejection(req)
      if (write !== null) return deny(write)
      if (!conn) return false // 已通过自校验；此刻没有宿主栅栏可委托（加载时已 warn）
      let code
      try {
        code = conn.requestRejection(req)
      } catch (err) {
        // 宿主校验抛错时拒绝请求。
        if (!rejected.warned) {
          rejected.warned = true
          try { console.warn('[whale-balance] 信任栅栏抛异常，已按拒绝处理：' + String((err && err.message) || err)) } catch (e2) {}
        }
        return deny(403)
      }
      if (code === undefined || code === null || code === false) return false
      return deny(typeof code === 'number' ? code : 403)
    }
    // 统一注册入口：所有路由自动套上信任栅栏
    const profile = profileStore(DSH_HOME)
    function activePlugin(id) {
      try { return pluginEnabled(profile.read(), id) } catch { return false }
    }
    const registeredPaths=new Set()
    function registerRoute(route) {
      if (registeredPaths.has(route.path)) throw Error('重复的插件或宿主路由 '+route.path)
      registeredPaths.add(route.path)
      const inner = route && route.handler
      const wrapped = Object.assign({}, route, {
        handler: async (req, res) => {
          if (rejected(req, res)) return
          return inner(req, res)
        },
      })
      return ctx.webServer.register(wrapped)
    }
    let imageBytes = null
    let gifBytes = null
    const disposers = []

    // 按会话保存等待提问或授权的状态。
    const waitState = { pending: null, sessionName: "" }
    const WAIT_QUESTION_TOOL = 'ask_user_question'
    // 会话标题优先取自 DSH sessionTitle 服务。
    function titleFromService(session) {
      try {
        const svc = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : null
        if (!svc || typeof svc.get !== 'function' || !session) return ''
        const snap = svc.get(session)
        const ti = typeof snap === 'string' ? snap : (snap && (snap.title || snap.text))
        return String(ti == null ? '' : ti).trim().slice(0, 120)
      } catch (err) { return '' }
    }

    function pickSessionName(session) {
      try {
        if (!session || typeof session !== 'object') return ''
        const cands = [session.name, session.title, session.label,
          session.summary && session.summary.title, session.summary && session.summary.name,
          session.meta && session.meta.title, session.meta && session.meta.name]
        for (const c of cands) { const s = String(c == null ? '' : c).trim(); if (s) return s.slice(0, 120) }
      } catch (err) {}
      return ''
    }
    // 提取 callId / approval id（字段位置随 DSH 版本略有差异，全都兜一遍）
    function eventCallId(event) {
      try {
        const d = (event && event.data) || {}
        const msg = d.message || {}
        const list = Array.isArray(msg.content) ? msg.content : []
        for (const c of list) if (c && (c.toolCallId || c.tool_call_id)) return String(c.toolCallId || c.tool_call_id)
        // DSH 实际把 callId 放在 event.data.message.callId 上（tool/result 的 payload 是 {turn,step,message}）。
        // 读出它能让「按 callId 精确解除」生效；读不到时下面的兜底逻辑仍会清空挂起
        // （挂起期间那一轮正卡在等用户回答，不会有别的 tool/result）。
        if (msg && (msg.callId || msg.toolCallId || msg.tool_call_id)) return String(msg.callId || msg.toolCallId || msg.tool_call_id)
        return String(d.callId || d.call_id || d.toolCallId || d.id || '')
      } catch (err) { return '' }
    }
    function notePendingEvent(sid, event, session) {
      try {
        const type = String((event && event.type) || '')
        const data = (event && event.data) || {}
        const now = Date.now()
        // session/title 事件更新标题；其他事件可补充会话名称。
        if (type === 'session/title') {
          const ti = String(data.title == null ? '' : data.title).trim()
          if (ti) waitState.sessionName = ti.slice(0, 120)
          return
        }
        // 三个来源，按可靠性排序：① sessionTitle 服务（可折叠日志，含启动前的标题）
        // ② session/title 事件（启动后新增/更新）③ session 对象字段（版本相关，兜底）
        const svcName = titleFromService(session)
        if (svcName) waitState.sessionName = svcName
        else {
          const name = pickSessionName(session)
          if (name) waitState.sessionName = name
        }
        if (type === 'tool/call' && String(data.name || data.toolName || '') === WAIT_QUESTION_TOOL) {
          waitState.pending = { kind: 'question', id: eventCallId(event) || ('q' + now), ts: now, session: sid }
          return
        }
        if (type === 'tool/result') {
          if (waitState.pending && waitState.pending.kind === 'question') {
            const cid = eventCallId(event)
            if (!cid || cid === waitState.pending.id) waitState.pending = null
          }
          return
        }
        if (type === 'approval/asked') {
          waitState.pending = { kind: 'approval', id: String(data.id || ('a' + now)), ts: now, session: sid }
          return
        }
        if (type.indexOf('approval/') === 0) {
          if (waitState.pending && waitState.pending.kind === 'approval') {
            const id2 = String(data.id || '')
            if (!id2 || id2 === waitState.pending.id) waitState.pending = null
          }
          return
        }
        if (type === 'turn/end' || type === 'turn/start') waitState.pending = null
      } catch (err) {}
    }

    // 子会话仍记账，subagent.mute 控制是否播放完成提醒。
    let subagentMuteCache = { at: 0, val: true }
    function subagentMuteOn() {
      try {
        const now = Date.now()
        if (now - subagentMuteCache.at < 2000) return subagentMuteCache.val
        const s = usageSettings.readUsageSettings()
        const sg = (s && typeof s.subagent === 'object' && s.subagent) ? s.subagent : {}
        subagentMuteCache = { at: now, val: sg.mute !== false } // 缺省 = 不提示
      } catch (err) {
        subagentMuteCache = { at: Date.now(), val: true }
      }
      return subagentMuteCache.val
    }
    const subagentSessions = new Set()
    const SUBAGENT_ID_MAX = 500
    function rememberSubagentSession(info) {
      try {
        const id = info && info.id ? String(info.id) : ''
        if (!id || subagentSessions.has(id)) return
        if (subagentSessions.size >= SUBAGENT_ID_MAX) {
          const keep = Array.from(subagentSessions).slice(-Math.floor(SUBAGENT_ID_MAX / 2))
          subagentSessions.clear()
          for (const k of keep) subagentSessions.add(k)
        }
        subagentSessions.add(id)
      } catch (err) {}
    }
    const usageStore=widgetSettingsStore(DSH_HOME,DATA_CANDIDATES_TAIL)
    const ledger=installWidgetServices({
      ctx,profile,usageStore,activePlugin,registerRoute,disposers,subagentSessions,subagentMuteOn,
      readBody,readBodyMax,readSizeConfig,normalizeUsageMode,loadBubbleConfig,writeBubbleConfig,
      DSH_HOME,DATA_CANDIDATES_TAIL,BUILD_VERSION,VERSION_LABEL,JSON_HEADERS,
    }).get('ledger')
    const usageSettings=ledger || usageStore.preferences()
    try { disposers.push(ctx.on('subagent/start', (info) => rememberSubagentSession(info))) } catch (err) {}
    try { disposers.push(ctx.on('subagent/end', (info) => rememberSubagentSession(info))) } catch (err) {}

    // 监听所有会话的追加事件；按会话 id 分桶，turn/end 时结算该会话本轮
    disposers.push(ctx.on('session/event', (session, event) => {
      const sid = session && session.id ? session.id : 'default'
      ledger?.handleSessionEvent(sid, event)
      notePendingEvent(sid, event, session)
    }))
    // 会话销毁时清理残留聚合，避免内存泄漏
    disposers.push(ctx.on('session/disposed', (session) => {
      if (session && session.id) ledger?.dropSession(session.id)
    }))

    function loadGif() {
      if (gifBytes) return gifBytes
      for (const p of RUA_GIF_CANDIDATES) {
        try {
          const bytes = fs.readFileSync(p)
          if (bytes && bytes.length > 0) {
            gifBytes = bytes
            return bytes
          }
        } catch (err) {}
      }
      throw new Error('rua gif not found')
    }

    function loadImage() {
      if (imageBytes) return imageBytes
      for (const p of IMAGE_CANDIDATES) {
        try {
          const bytes = fs.readFileSync(p)
          if (bytes && bytes.length > 0) {
            imageBytes = bytes
            return bytes
          }
        } catch (err) {}
      }
      throw new Error('whale image not found')
    }
    function normalizeUsageMode() {
      return 'ledger' // 小鲸鱼记账为唯一记账方式
    }

    function readSizeConfig() {
      for (const p of SIZE_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          if (parsed && typeof parsed.scale === 'number') {
            return {
              scale: parsed.scale,
              sound: parsed.sound !== false,
              vol: typeof parsed.vol === 'number' ? parsed.vol : 0.9,
              soundSet: typeof parsed.soundSet === 'string' && parsed.soundSet ? parsed.soundSet : 'duck',
              usageMode: normalizeUsageMode(parsed.usageMode),
              peakMode: parsed.peakMode === 'liangwen' || parsed.peakMode === 'qiangqiang' ? parsed.peakMode : 'default',
              bubbleOn: parsed.bubbleOn !== false,
              // 按压音效和全局音效分别保存开关。
              pressOn: parsed.pressOn !== false,
              turnCostOn: parsed.turnCostOn !== false,
              turnCostCloseMs: typeof parsed.turnCostCloseMs === 'number' ? parsed.turnCostCloseMs : 5000,
              scrollGapOn: parsed.scrollGapOn === true,
              scrollGapPx: typeof parsed.scrollGapPx === 'number' ? Math.round(parsed.scrollGapPx) : 17,
              menuBtnHide: parsed.menuBtnHide === true,
              // 关闭本机统计后跳过 Codex 会话目录扫描。
              codexStatsOn: parsed.codexStatsOn !== false,
            }
          }
        } catch (err) {}
      }
      return null
    }

    function writeSizeConfig(scale, sound, vol, soundSet, usageMode, peakMode, bubbleOn, pressOnArg, turnCostOn, turnCostCloseMs, scrollGapOn, scrollGapPx, menuBtnHide, codexStatsOnArg) {
      const um = normalizeUsageMode(usageMode)
      const pm = peakMode === 'liangwen' || peakMode === 'qiangqiang' ? peakMode : 'default'
      const bo = bubbleOn !== false
      const po = pressOnArg !== false // 按压和松开音效默认开启。
      const tco = turnCostOn !== false
      const tcc = typeof turnCostCloseMs === 'number' ? (turnCostCloseMs > 0 ? turnCostCloseMs : 0) : 5000
      const sgo = scrollGapOn === true
      const sgp = typeof scrollGapPx === 'number' && scrollGapPx > 0 ? Math.round(scrollGapPx) : 0
      const mbh = menuBtnHide === true
      const cso = codexStatsOnArg !== false
      const body = JSON.stringify({
        scale: scale,
        sound: sound !== false,
        vol: typeof vol === 'number' ? vol : 0.9,
        soundSet: typeof soundSet === 'string' && soundSet ? soundSet : 'duck',
        usageMode: um,
        peakMode: pm,
        bubbleOn: bo,
        pressOn: po,
        turnCostOn: tco,
        turnCostCloseMs: tcc,
        scrollGapOn: sgo,
        scrollGapPx: sgp,
        menuBtnHide: mbh,
        codexStatsOn: cso,
        updatedAt: new Date().toISOString(),
      })
      let lastSizeErr = null
      for (const p of SIZE_FILE_CANDIDATES) {
        try {
          fs.writeFileSync(p, body, 'utf8')
          return {
            ok: true,
            scale: scale,
            sound: sound !== false,
            vol: typeof vol === 'number' ? vol : 0.9,
            soundSet: typeof soundSet === 'string' && soundSet ? soundSet : 'duck',
            usageMode: um,
            peakMode: pm,
            bubbleOn: bo,
            pressOn: po,
            turnCostOn: tco,
            turnCostCloseMs: tcc,
            scrollGapOn: sgo,
            scrollGapPx: sgp,
            menuBtnHide: mbh,
            codexStatsOn: cso,
          }
        } catch (err) { lastSizeErr = err }
      }
      // 返回文件系统的错误码，便于区分权限问题和路径错误。
      return { ok: false, error: '无法持久化挂件尺寸' + (lastSizeErr && lastSizeErr.message ? '：' + lastSizeErr.message : '') }
    }

    function readBody(req) {
      return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', (c) => {
          size += c.length
          if (size > 8192) {
            reject(new Error('body too large'))
            req.destroy()
            return
          }
          chunks.push(c)
        })
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        req.on('error', reject)
      })
    }

    function readBodyMax(req, maxBytes) {
      return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', (c) => {
          size += c.length
          if (size > maxBytes) {
            reject(new Error('body too large'))
            req.destroy()
            return
          }
          chunks.push(c)
        })
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        req.on('error', reject)
      })
    }

    // —— 自定义角色存储：whale-roles/ 目录，每个角色一个 <id>.png + roles.json 索引 ——
    function pickRoleDir() {
      for (const p of ROLE_DIR_CANDIDATES) {
        try {
          fs.mkdirSync(p, { recursive: true })
          fs.accessSync(p, fs.constants.W_OK)
          return p
        } catch (err) {}
      }
      return ROLE_DIR_CANDIDATES[0]
    }

    function readRolesIndex() {
      const dir = pickRoleDir()
      let index = { version: 1, roles: [] }
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, ROLE_INDEX_NAME), 'utf8'))
        if (Array.isArray(parsed?.roles)) index = parsed
      } catch (err) {}
      for (const [id, { name }] of BUILTIN_ROLES) {
        if (!index.roles.some(role => role?.id === id)) {
          index.roles.push({ id, name, pinnedAt: id === ROLE_DEFAULT_ID ? 1 : null, createdAt: 0 })
        }
      }
      return index
    }

    function writeRolesIndex(index) {
      const dir = pickRoleDir()
      try {
        fs.writeFileSync(path.join(dir, ROLE_INDEX_NAME), JSON.stringify(index, null, 2), 'utf8')
        return true
      } catch (err) {
        return false
      }
    }

    // 排序：置顶的在前（pinnedAt 大者先，即最新置顶在最上面），未置顶按创建时间倒序
    function sortRoles(roles) {
      return roles.slice().sort((a, b) => {
        const ap = a.pinnedAt && a.pinnedAt > 0 ? a.pinnedAt : 0
        const bp = b.pinnedAt && b.pinnedAt > 0 ? b.pinnedAt : 0
        if (ap && bp) return bp - ap
        if (ap) return -1
        if (bp) return 1
        return (b.createdAt || 0) - (a.createdAt || 0)
      })
    }

    function rolesPayload() {
      const index = readRolesIndex()
      return {
        ok: true,
        roles: sortRoles(index.roles).map((r) => ({
          id: r.id,
          builtin: BUILTIN_ROLES.has(r.id),
          name: String(r.name || r.id),
          url: r.id === ROLE_DEFAULT_ID ? '/dsh-whale/image.png' : '/dsh-whale/role-image.png?id=' + encodeURIComponent(r.id),
          pinned: !!(r.pinnedAt && r.pinnedAt > 0),
          pinnedAt: r.pinnedAt || null,
          createdAt: r.createdAt || null,
          // format: 'png' | 'gif' | 'apng'（旧角色无 format 字段 → png）
          format: r.format === 'gif' || r.format === 'apng' ? r.format : 'png',
        })),
      }
    }

    // 角色文件按格式映射扩展名：gif→.gif，apng/png→.png（APNG 文件仍是 PNG 容器）
    function roleFileExt(format) {
      return format === 'gif' ? 'gif' : 'png'
    }

    function roleFilePath(id, format) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || BUILTIN_ROLES.has(id)) return null
      return path.join(pickRoleDir(), id + '.' + roleFileExt(format))
    }

    function roleImagePath(id) {
      const image = BUILTIN_ROLES.get(id)?.image
      if (image) return path.join(PACKAGE_ROOT, 'assets', 'roles', image)
      // 查找角色元数据确定扩展名；找不到默认 png
      const { role } = roleIndexFind(id)
      const format = role && (role.format === 'gif' || role.format === 'apng') ? role.format : 'png'
      const p = roleFilePath(id, format)
      return p
    }

    function roleIdFromUrl(url) {
      try {
        const q = String(url || '').split('?')[1] || ''
        const m = /(?:^|&)id=([^&]+)/.exec(q)
        return m ? decodeURIComponent(m[1]) : ''
      } catch (err) { return '' }
    }

    function roleIndexFind(id) {
      const index = readRolesIndex()
      const role = index.roles.find((r) => r && r.id === id)
      return { index, role }
    }

    // —— 自定义音频：whale-audio/ 目录，片段 <id>.wav + audio.json 索引 ——
    function pickAudioDir() {
      for (const p of AUDIO_DIR_CANDIDATES) {
        try {
          fs.mkdirSync(p, { recursive: true })
          fs.accessSync(p, fs.constants.W_OK)
          return p
        } catch (err) {}
      }
      return AUDIO_DIR_CANDIDATES[0]
    }

    function defaultAudioIndex() {
      return { version: 1, groups: [], fragments: [] }
    }

    function readAudioIndex() {
      const dir = pickAudioDir()
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, AUDIO_INDEX_NAME), 'utf8'))
        if (parsed && Array.isArray(parsed.groups) && Array.isArray(parsed.fragments)) {
          return parsed
        }
      } catch (err) {}
      return defaultAudioIndex()
    }

    function writeAudioIndex(index) {
      const dir = pickAudioDir()
      try {
        fs.writeFileSync(path.join(dir, AUDIO_INDEX_NAME), JSON.stringify(index, null, 2), 'utf8')
        return true
      } catch (err) {
        return false
      }
    }

    // 自定义片段 id -> 文件路径；预设片段无文件
    function audioFragmentPath(id) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null
      if (PRESET_FRAGMENTS[id]) return null
      return path.join(pickAudioDir(), id + '.wav')
    }

    function audioIdFromUrl(url) {
      try {
        const q = String(url || '').split('?')[1] || ''
        const m = /(?:^|&)id=([^&]+)/.exec(q)
        return m ? decodeURIComponent(m[1]) : ''
      } catch (err) { return '' }
    }

    // 片段列表：预设片段 + 用户自定义片段
    function audioFragmentsPayload() {
      const index = readAudioIndex()
      const presets = Object.keys(PRESET_FRAGMENTS).map((k) => ({
        id: k,
        name: PRESET_FRAGMENTS[k].name,
        preset: true,
      }))
      const custom = index.fragments.map((f) => ({
        id: f.id,
        name: String(f.name || f.id),
        preset: false,
        createdAt: f.createdAt || null,
      }))
      return presets.concat(custom)
    }

    // 音效组列表：预设组 + 用户自定义组（置顶优先，组内按创建时间倒序）
    function audioGroupsPayload() {
      const index = readAudioIndex()
      // 排序：置顶的自定义组最前，其次预设组，最后未置顶的自定义组（按创建时间倒序）
      const customs = index.groups.slice().map((g) => ({
        id: g.id,
        name: String(g.name || g.id),
        press: typeof g.press === 'string' ? g.press : null,
        release: typeof g.release === 'string' ? g.release : null,
        preset: false,
        pinned: !!(g.pinnedAt && g.pinnedAt > 0),
        pinnedAt: g.pinnedAt || null,
        createdAt: g.createdAt || 0,
      }))
      const pinned = customs.filter((g) => g.pinned).sort((a, b) => b.pinnedAt - a.pinnedAt)
      const unpinned = customs.filter((g) => !g.pinned).sort((a, b) => b.createdAt - a.createdAt)
      const presets = Object.keys(PRESET_GROUPS).map((k) => {
        const g = PRESET_GROUPS[k]
        return { id: g.id, name: g.name, press: g.press, release: g.release, preset: true, pinned: false, pinnedAt: null, createdAt: 0 }
      })
      return pinned.concat(presets, unpinned)
    }

    function audioPayload() {
      return {
        ok: true,
        groups: audioGroupsPayload(),
        fragments: audioFragmentsPayload(),
      }
    }

    // 取片段音频字节：内置随包片段 → 预设(SOUND_SETS) → 自定义 whale-audio/<id>.wav
    function loadAudioFragmentBytes(fragId) {
      if (BUILTIN_FRAGMENT_FILES[fragId]) {
        return loadSound(BUILTIN_FRAGMENT_FILES[fragId])
      }
      if (PRESET_FRAGMENTS[fragId]) {
        // 预设片段映射到对应音效文件：ya1->duck.press, ya2->duck.release, d1->fx1.press, d2->fx1.release
        const map = { ya1: ['duck', 'press'], ya2: ['duck', 'release'], d1: ['fx1', 'press'], d2: ['fx1', 'release'] }
        const [setName, slot] = map[fragId]
        const set = SOUND_SETS[setName]
        if (!set) return null
        return loadSound(set[slot])
      }
      const p = audioFragmentPath(fragId)
      if (!p) return null
      try {
        const bytes = fs.readFileSync(p)
        if (bytes && bytes.length > 0) return bytes
      } catch (err) {}
      return null
    }

    // 组内实际使用的片段：若自定义组引用的片段被删，回退到预设
    // 返回 '' 表示该槽显式留空（该事件静音），调用方应据此不发音频
    function groupFragmentId(groupId, slot) {
      const custom = readAudioIndex().groups.find((g) => g && g.id === groupId)
      if (custom) {
        const fid = custom[slot]
        if (fid === '') return ''
        if (fid) {
          if (PRESET_FRAGMENTS[fid]) return fid
          if (customFragExists(fid)) return fid
        }
        // 无字段/引用失效 → 回退预设：新组无引用时用 duck
        return slot === 'press' ? PRESET_GROUPS.duck.press : PRESET_GROUPS.duck.release
      }
      const preset = PRESET_GROUPS[groupId]
      if (preset) return preset[slot]
      return slot === 'press' ? PRESET_GROUPS.duck.press : PRESET_GROUPS.duck.release
    }

    function customFragExists(id) {
      try {
        const p = audioFragmentPath(id)
        if (!p) return false
        const st = fs.statSync(p)
        return st.isFile()
      } catch (err) { return false }
    }

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/image.png',
      handler: (req, res) => {
        try {
          const bytes = loadImage()
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('whale image unavailable: ' + String((err && err.message) || err))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/rua.gif',
      handler: (req, res) => {
        try {
          const bytes = loadGif()
          res.writeHead(200, {
            'Content-Type': 'image/gif',
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('rua gif unavailable: ' + String((err && err.message) || err))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/size.json',
      handler: async (req, res) => {
        if (req.method === 'PUT' || req.method === 'POST') {
          try {
            const body = await readBody(req)
            const parsed = JSON.parse(body)
            const scale = typeof parsed.scale === 'number' ? parsed.scale : null
            if (scale === null) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'missing scale' }))
              return
            }
            // 局部更新只覆盖请求中提供的字段。
            const old = readSizeConfig() || {}
            const pickB = (v, cur, dflt) => (typeof v === 'boolean' ? v : (typeof cur === 'boolean' ? cur : dflt))
            const pickN = (v, cur, dflt) => (typeof v === 'number' ? v : (typeof cur === 'number' ? cur : dflt))
            const pickS = (v, cur, dflt) => (typeof v === 'string' && v ? v : (typeof cur === 'string' && cur ? cur : dflt))
            // 用量模式变化时让余额缓存失效，下次请求立即按新模式计算
            if (typeof parsed.usageMode === 'string') {
              if (normalizeUsageMode(old.usageMode) !== normalizeUsageMode(parsed.usageMode)) {
                ledger?.invalidateBalance()
              }
            }
            const result = writeSizeConfig(
              scale,
              pickB(parsed.sound, old.sound, true),
              pickN(parsed.vol, old.vol, 0.9),
              pickS(parsed.soundSet, old.soundSet, 'duck'),
              typeof parsed.usageMode === 'string' ? parsed.usageMode : old.usageMode,
              typeof parsed.peakMode === 'string' ? parsed.peakMode : old.peakMode,
              pickB(parsed.bubbleOn, old.bubbleOn, true),
              pickB(parsed.pressOn, old.pressOn, true),
              pickB(parsed.turnCostOn, old.turnCostOn, true),
              pickN(parsed.turnCostCloseMs, old.turnCostCloseMs, 5000),
              pickB(parsed.scrollGapOn, old.scrollGapOn, false),
              pickN(parsed.scrollGapPx, old.scrollGapPx, 17),
              pickB(parsed.menuBtnHide, old.menuBtnHide, false),
              pickB(parsed.codexStatsOn, old.codexStatsOn, true)
            )
            res.writeHead(result.ok ? 200 : 500, JSON_HEADERS)
            // 配置刚变（可能刚关掉/打开 Codex 统计）→ 丢掉旧快照，让下一次请求立刻反映新设置
            if (result.ok) { try { ledger?.codexInvalidate() } catch (err) {} }
            res.end(JSON.stringify(result))
          } catch (err) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }))
          }
          return
        }
        res.writeHead(200, JSON_HEADERS)
        // 配置响应包含插件版本。
        res.end(JSON.stringify(Object.assign({}, readSizeConfig() || {}, {
          version: BUILD_VERSION,
          versionLabel: VERSION_LABEL,
        })))
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/wait.json',
      handler: (req, res) => {
        // 向挂件提供当前会话的等待状态。
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({
          ok: true,
          pending: waitState.pending,
          sessionName: waitState.sessionName || '',
        }))
      },
    }))
    // DSH 版本优先读环境变量，再从宿主包清单读取。
    let dshVersionCache = null
    function dshVersionOf() {
      if (dshVersionCache !== null) return dshVersionCache
      let v = ''
      try { v = String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || '') } catch (err) {}
      if (!v) {
        try {
          const roots = [process.argv[1], process.argv[0], process.execPath]
          for (const r of roots) {
            if (!r) continue
            let dir
            try { dir = path.dirname(fs.realpathSync(r)) } catch { continue }
            for (let up = 0; up < 8; up++) {
              try {
                const pj = path.join(dir, 'package.json')
                if (fs.existsSync(pj)) {
                  const j = JSON.parse(fs.readFileSync(pj, 'utf8'))
                  const nm = String((j && j.name) || '')
                  if (nm === '@deepseek-ai/dsh' || nm === 'dsh' || nm === 'dsh-cli') {
                    v = String((j && j.version) || '')
                    if (v) break
                  }
                }
              } catch (err) {}
              const parent = path.dirname(dir)
              if (parent === dir) break
              dir = parent
            }
            if (v) break
          }
        } catch (err) {}
      }
      dshVersionCache = v || 'unknown'
      return dshVersionCache
    }
    // 根据请求的 User-Agent 区分网页与 Electron 客户端。
    function clientKindOf(req) {
      try {
        const ua = String((req && req.headers && (req.headers['user-agent'] || req.headers['User-Agent'])) || '')
        const electron = /electron/i.test(ua)
        return { kind: electron ? 'desktop' : 'web', via: electron ? 'ua-electron' : 'ua-browser' }
      } catch (err) { return { kind: 'unknown', via: 'error' } }
    }
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/about.json',
      handler: (req, res) => {
        try {
          const report = localDiagnostics({ home: DSH_HOME, client: clientKindOf(req).kind, dshVersion: dshVersionOf(), startedAt })
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(report))
        } catch {
          res.writeHead(500, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: '暂时无法读取社牛鲸鱼诊断信息' }))
        }
      },
    }))
    const checkProjectUpdate = updateChecker()
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/update-check.json',
      handler: async (req, res) => {
        try {
          const result = await checkProjectUpdate()
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(result))
        } catch {
          res.writeHead(502, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: '暂时无法核对 GitHub 分支版本，请稍后重试' }))
        }
      },
    }))

    // 用量设置(任务结束音/余额预警/今日预算)
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/usage-settings.json',
      handler: async (req, res) => {
        try {
          if (req.method === 'PUT' || req.method === 'POST') {
            const body = await readBody(req)
            const parsed = JSON.parse(body || '{}')
            if (!parsed || typeof parsed !== 'object') throw new Error('bad body')
            const result = usageSettings.writeUsageSettings(parsed)
            res.writeHead(result.ok ? 200 : 400, JSON_HEADERS)
            res.end(JSON.stringify(result))
            return
          }
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, settings: usageSettings.readUsageSettings() }))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/roles.json',
      handler: async (req, res) => {
        if (req.method === 'POST' || req.method === 'PUT') {
          try {
            // 放宽到 30MB：支持最大 20MB 的 GIF（base64 膨胀约 1.33 倍）
            const body = await readBodyMax(req, 30 * 1024 * 1024)
            const parsed = JSON.parse(body)
            const name = String(parsed.name || '').trim().slice(0, 20) || '新角色'
            const image = String(parsed.image || '')
            const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(image)
            if (!m) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
              return
            }
            const buf = Buffer.from(m[2], 'base64')
            if (buf.length < 8 || buf.length > 20 * 1024 * 1024) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'image too large' }))
              return
            }
            // format：客户端显式告知 gif/apng（APNG 的 dataURL 是 image/png，需客户端区分）；
            // 未显式给时按 dataURL 的 MIME 推断（gif→gif，其余 png）
            const declared = parsed.format === 'gif' ? 'gif' : (parsed.format === 'apng' ? 'apng' : null)
            const fmt = declared || (m[1] === 'gif' ? 'gif' : 'png')
            const id = 'role_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
            const dir = pickRoleDir()
            fs.writeFileSync(path.join(dir, id + '.' + roleFileExt(fmt)), buf)
            const index = readRolesIndex()
            index.roles.push({ id, name, format: fmt, pinnedAt: null, createdAt: Date.now() })
            writeRolesIndex(index)
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(rolesPayload()))
          } catch (err) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
          }
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(rolesPayload()))
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-pin.json',
      handler: async (req, res) => {
        try {
          const body = await readBodyMax(req, 8192)
          const parsed = JSON.parse(body)
          const id = String(parsed.id || '')
          const { index, role } = roleIndexFind(id)
          if (!role) {
            res.writeHead(404, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'role not found' }))
            return
          }
          role.pinnedAt = parsed.pinned === true ? Date.now() : null
          writeRolesIndex(index)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(rolesPayload()))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-delete.json',
      handler: async (req, res) => {
        try {
          const body = await readBodyMax(req, 8192)
          const parsed = JSON.parse(body)
          const id = String(parsed.id || '')
          if (BUILTIN_ROLES.has(id)) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: '内置角色随插件提供' }))
            return
          }
          const { index, role } = roleIndexFind(id)
          if (!role) {
            res.writeHead(404, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'role not found' }))
            return
          }
          // 先按角色 format 确定文件路径（必须在从索引移除之前，否则查不到 format 默认成 png，删不掉 .gif）
          const fmt = role.format === 'gif' || role.format === 'apng' ? role.format : 'png'
          const p = roleFilePath(id, fmt)
          index.roles = index.roles.filter((r) => r.id !== id)
          writeRolesIndex(index)
          if (p) { try { fs.unlinkSync(p) } catch (err) {} }
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(rolesPayload()))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-image.png',
      handler: (req, res) => {
        try {
          const id = roleIdFromUrl(req.url)
          const p = roleImagePath(id)
          if (!p) throw new Error('bad role id')
          const bytes = fs.readFileSync(p)
          // 按角色格式返回对应 MIME：gif 动图 → image/gif；png/apng 都是 PNG 容器 → image/png
          const { role } = roleIndexFind(id)
          const mime = role && role.format === 'gif' ? 'image/gif' : 'image/png'
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('role image unavailable')
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/audio.json',
      handler: async (req, res) => {
        if (req.method === 'POST' || req.method === 'PUT') {
          try {
            const body = await readBodyMax(req, 8 * 1024 * 1024)
            const parsed = JSON.parse(body)
            const action = parsed.action
            const index = readAudioIndex()
            if (action === 'upload-fragment') {
              const name = String(parsed.name || '').trim().slice(0, 40) || '未命名音频'
              const audio = String(parsed.audio || '')
              const m = /^data:audio\/wav;base64,([A-Za-z0-9+/=]+)$/.exec(audio)
              if (!m) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'invalid wav data' }))
                return
              }
              const buf = Buffer.from(m[1], 'base64')
              if (buf.length < 44 || buf.length > 8 * 1024 * 1024) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'audio too large' }))
                return
              }
              const id = 'audio_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
              fs.writeFileSync(path.join(pickAudioDir(), id + '.wav'), buf)
              index.fragments.push({ id, name, createdAt: Date.now() })
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, id, fragments: audioFragmentsPayload() }))
              return
            }
            if (action === 'save-group') {
              const id = String(parsed.id || '')
              const name = String(parsed.name || '').trim().slice(0, 20) || '未命名音效组'
              const press = String(parsed.press ?? '')
              const release = String(parsed.release ?? '')
              // 校验引用片段存在（预设或自定义）；空字符串=该槽留空(该事件静音)，允许保存
              const frags = audioFragmentsPayload().map((f) => f.id)
              const validPress = press === '' ? '' : (frags.includes(press) ? press : PRESET_GROUPS.duck.press)
              const validRelease = release === '' ? '' : (frags.includes(release) ? release : PRESET_GROUPS.duck.release)
              if (id && index.groups.some((g) => g.id === id)) {
                const g = index.groups.find((x) => x.id === id)
                g.name = name
                g.press = validPress
                g.release = validRelease
              } else {
                const gid = 'group_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
                index.groups.push({ id: gid, name, press: validPress, release: validRelease, pinnedAt: null, createdAt: Date.now() })
              }
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, groups: audioGroupsPayload() }))
              return
            }
            if (action === 'delete-group') {
              const id = String(parsed.id || '')
              if (PRESET_GROUPS[id]) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'cannot delete preset group' }))
                return
              }
              index.groups = index.groups.filter((g) => g.id !== id)
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, groups: audioGroupsPayload() }))
              return
            }
            if (action === 'delete-fragment') {
              const id = String(parsed.id || '')
              if (PRESET_FRAGMENTS[id]) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'cannot delete preset fragment' }))
                return
              }
              index.fragments = index.fragments.filter((f) => f.id !== id)
              writeAudioIndex(index)
              const p = audioFragmentPath(id)
              if (p) { try { fs.unlinkSync(p) } catch (err) {} }
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, fragments: audioFragmentsPayload(), groups: audioGroupsPayload() }))
              return
            }
            if (action === 'pin-group') {
              const id = String(parsed.id || '')
              const g = index.groups.find((x) => x.id === id)
              if (!g) {
                res.writeHead(404, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'group not found' }))
                return
              }
              g.pinnedAt = parsed.pinned === true ? Date.now() : null
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, groups: audioGroupsPayload() }))
              return
            }
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'unknown action' }))
          } catch (err) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
          }
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(audioPayload()))
      },
    }))

    // 音频路由使用无扩展名的地址，并显式发送媒体类型。
    const audioFragmentHandler = (req, res) => {
        try {
          const id = audioIdFromUrl(req.url)
          const bytes = loadAudioFragmentBytes(id)
          if (!bytes) throw new Error('bad fragment id')
          // 预设/内置片段可能是 mp3 也可能是 wav —— Content-Type 必须与字节匹配，
          // 否则浏览器解码路径/加载行为异常（MIME 与字节不符会导致听感差异）
          const mime = fragmentMime(id)
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('audio fragment unavailable')
        }
      }
    disposers.push(registerRoute({ kind: 'exact', path: '/dsh-whale/audio-fragment', handler: audioFragmentHandler }))
    disposers.push(registerRoute({ kind: 'exact', path: '/dsh-whale/audio-fragment.wav', handler: audioFragmentHandler }))

    // 片段字节对应的 MIME：内置/预设片段按声明，自定义片段一律 wav
    function fragmentMime(fragId) {
      const f = PRESET_FRAGMENTS[fragId]
      return (f && f.mime) || 'audio/wav'
    }

    function loadSound(candidates) {
      for (const p of candidates) {
        try {
          const bytes = fs.readFileSync(p)
          if (bytes && bytes.length > 0) return bytes
        } catch (err) {}
      }
      return null
    }

    function serveSound(req, res, candidates) {
      const bytes = loadSound(candidates)
      if (!bytes) {
        // 音频缺失的响应也禁用缓存。
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('sound unavailable')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-store',
        'Content-Length': String(bytes.length),
      })
      res.end(bytes)
    }

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/sound/press.mp3',
      handler: (req, res) => {
        const set = SOUND_SETS[soundSetFromUrl(req.url)] || SOUND_SETS.duck
        // 自定义音效组：set 为组 id 时按组内 press 片段取音频
        const setName = soundSetFromUrl(req.url)
        if (setName && !SOUND_SETS[setName]) {
          const fragId = groupFragmentId(setName, 'press')
          if (fragId === '') { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return } // 留空的音频槽位表示静音。
          const bytes = loadAudioFragmentBytes(fragId)
          if (bytes) {
            res.writeHead(200, {
              'Content-Type': fragmentMime(fragId),
              'Cache-Control': 'no-store',
              'Content-Length': String(bytes.length),
            })
            res.end(bytes)
            return
          }
        }
        serveSound(req, res, set.press)
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/sound/release.mp3',
      handler: (req, res) => {
        const set = SOUND_SETS[soundSetFromUrl(req.url)] || SOUND_SETS.duck
        const setName = soundSetFromUrl(req.url)
        if (setName && !SOUND_SETS[setName]) {
          const fragId = groupFragmentId(setName, 'release')
          if (fragId === '') { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return } // 留空的音频槽位表示静音。
          const bytes = loadAudioFragmentBytes(fragId)
          if (bytes) {
            res.writeHead(200, {
              'Content-Type': fragmentMime(fragId),
              'Cache-Control': 'no-store',
              'Content-Length': String(bytes.length),
            })
            res.end(bytes)
            return
          }
        }
        serveSound(req, res, set.release)
      },
    }))

    function pickBubbleImgDir() {
      for (const p of BUBBLE_IMG_DIR_CANDIDATES) {
        try {
          fs.mkdirSync(p, { recursive: true })
          fs.accessSync(p, fs.constants.W_OK)
          return p
        } catch (err) {}
      }
      return BUBBLE_IMG_DIR_CANDIDATES[0]
    }
    function defaultBubbleImgIndex() {
      return { version: 1, images: [] }
    }
    function readBubbleImgIndex() {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(pickBubbleImgDir(), BUBBLE_IMG_INDEX_NAME), 'utf8'))
        if (parsed && Array.isArray(parsed.images)) return parsed
      } catch (err) {}
      return defaultBubbleImgIndex()
    }
    function writeBubbleImgIndex(index) {
      try {
        fs.writeFileSync(path.join(pickBubbleImgDir(), BUBBLE_IMG_INDEX_NAME), JSON.stringify(index, null, 2), 'utf8')
        return true
      } catch (err) {
        return false
      }
    }
    function bubbleImgPayload() {
      const index = readBubbleImgIndex()
      // 内置默认图常驻(先列出,不占 createdAt 排序;用户图库含同 id 时不重复)
      const seen = {}
      index.images.forEach((im) => { seen[im.id] = 1 })
      const builtins = DEFAULT_BUBBLE_IMGS.filter((d) => !seen[d.id]).map((d) => ({
        id: d.id,
        name: String(d.name || d.id),
        format: d.format === 'gif' ? 'gif' : 'png',
        url: '/dsh-whale/bubble-img.png?id=' + encodeURIComponent(d.id),
        createdAt: null,
        builtin: true,
      }))
      return {
        ok: true,
        images: builtins.concat(index.images.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((im) => ({
          id: im.id,
          name: String(im.name || im.id),
          format: im.format === 'gif' ? 'gif' : 'png',
          url: '/dsh-whale/bubble-img.png?id=' + encodeURIComponent(im.id),
          createdAt: im.createdAt || null,
        }))),
      }
    }
    function bubbleImgIdFromUrl(url) {
      try {
        const q = String(url || '').split('?')[1] || ''
        const m = /(?:^|&)id=([^&]+)/.exec(q)
        return m ? decodeURIComponent(m[1]) : ''
      } catch (err) { return '' }
    }
    function loadBubbleConfig() {
      for (const p of BUBBLE_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          if (parsed && parsed.v === 1) return parsed
        } catch (err) {}
      }
      return null
    }
    // 校验自定义泡泡框的 SVG 标签与属性。
    const FRAME_SVG_TAGS = ['path', 'ellipse', 'circle', 'rect', 'polygon', 'polyline', 'g']
    // 允许 circle 元素的半径属性 r。
    const FRAME_SVG_ATTRS = ['d', 'points', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'fill', 'stroke',
      'stroke-width', 'stroke-dasharray', 'stroke-linejoin', 'stroke-linecap', 'transform', 'opacity', 'fill-opacity', 'stroke-opacity']
    function frameColorOk(v, def) {
      const s = String(v == null ? '' : v).trim()
      if (/^#[0-9a-fA-F]{3}$/.test(s) || /^#[0-9a-fA-F]{6}$/.test(s)) return s
      if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/.test(s)) return s
      if (s === 'transparent' || s === 'none') return s
      return def
    }
    function frameNumIn(v, def, min, max) {
      const n = Number(v)
      let x = isFinite(n) ? n : def
      if (typeof min === 'number' && x < min) x = min
      if (typeof max === 'number' && x > max) x = max
      return Math.round(x * 1000) / 1000
    }
    function frameSvgSanitize(code) {
      let s = String(code == null ? '' : code).slice(0, 8000)
      if (!s) return ''
      // 整块危险元素直接删（含内容）
      s = s.replace(/<\s*(script|foreignObject|style|iframe|image|use|animate|set)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      s = s.replace(/<\s*(script|foreignObject|style|iframe|image|use|animate|set)\b[^>]*\/?>/gi, '')
      // 只保留白名单标签；其它标签（含自闭合）整体删除
      s = s.replace(/<\s*\/?\s*([A-Za-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/g, (m0, tag, attrs) => {
        const t = String(tag)
        if (FRAME_SVG_TAGS.indexOf(t) < 0) return ''
        const closing = /^<\s*\//.test(m0)
        // 重建 SVG 标签时保留自闭合形式。
        const selfClose = /\/\s*>$/.test(m0)
        let out = '<' + (closing ? '/' : '') + t
        if (!closing) {
          const re = /([A-Za-z][\w:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g
          let m
          let kept = 0
          while ((m = re.exec(attrs))) {
            const name = String(m[1]).toLowerCase()
            const val = String(m[3] !== undefined ? m[3] : m[4])
            if (FRAME_SVG_ATTRS.indexOf(name) < 0) continue
            // 值里也不许出现 javascript:/url(/expression
            if (/javascript:|url\s*\(|expression\s*\(/i.test(val)) continue
            if (/[<>]/.test(val)) continue
            out += ' ' + name + '="' + val.replace(/"/g, '&quot;') + '"'
            kept++
          }
          void kept
        }
        return out + ((selfClose && !closing) ? '/>' : '>')
      })
      // 只保留允许的标签和属性，删除其余文本节点。
      s = s.replace(/[^<>]+(?=<|$)/g, '')
      return s
    }
    function frameSanitizeOne(raw, idx) {
      const s = raw && typeof raw === 'object' ? raw : {}
      let id = String(s.id == null ? '' : s.id).trim().slice(0, 64)
      if (!id) id = 'frame_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
      const slotsIn = s.slots && typeof s.slots === 'object' ? s.slots : {}
      function slot(kind) {
        const d = slotsIn[kind] && typeof slotsIn[kind] === 'object' ? slotsIn[kind] : {}
        const paint = d.paint && typeof d.paint === 'object' ? d.paint : {}
        const out = {
          dx: frameNumIn(d.dx, 0, -1026, 1026),
          dy: frameNumIn(d.dy, 0, -700, 700),
          scale: frameNumIn(d.scale, 1, 0.2, 4),
          kind: d.kind === 'image' ? 'image' : 'svg',
          svgPreset: ['classic', 'roundrect', 'zigzag', 'custom'].indexOf(String(d.svgPreset)) >= 0 ? String(d.svgPreset) : 'classic',
          svgCode: frameSvgSanitize(d.svgCode),
          imgId: String(d.imgId == null ? '' : d.imgId).slice(0, 64),
          imgScale: frameNumIn(d.imgScale, 1, 0.1, 6),
          imgOpacity: frameNumIn(d.imgOpacity, 1, 0, 1),
          paint: {
            bgOn: paint.bgOn === undefined ? true : paint.bgOn !== false,
            bg: frameColorOk(paint.bg, '#FFFFFF'),
            bgAlpha: frameNumIn(paint.bgAlpha, 1, 0, 1),
            lineOn: paint.lineOn === undefined ? true : paint.lineOn !== false,
            line: frameColorOk(paint.line, '#203170'),
            lineW: frameNumIn(paint.lineW, 18, 0, 120),
            lineAlpha: frameNumIn(paint.lineAlpha, 1, 0, 1),
            dashOn: paint.dashOn === true,
            dash: /^[0-9][0-9.,\s]*$/.test(String(paint.dash == null ? '' : paint.dash).trim()) ? String(paint.dash).trim().slice(0, 40) : '0',
            cap: ['butt', 'square', 'round'].indexOf(String(paint.cap)) >= 0 ? String(paint.cap) : 'round',
            join: ['miter', 'bevel', 'round'].indexOf(String(paint.join)) >= 0 ? String(paint.join) : 'round',
          },
        }
        if (kind === 'small1' || kind === 'small2') out.on = d.on === undefined ? true : d.on !== false
        return out
      }
      const safe = s.safe && typeof s.safe === 'object' ? s.safe : {}
      const w = frameNumIn(safe.w, 646, 40, 1026)
      const h = frameNumIn(safe.h, 400, 40, 700)
      return {
        id: id,
        name: String(s.name == null ? '' : s.name).trim().slice(0, 24) || ('泡泡框' + (idx + 1)),
        builtin: s.builtin === true,
        pinned: Math.round(frameNumIn(s.pinned, 0, 0, 9999)),
        createdAt: Math.round(frameNumIn(s.createdAt, Date.now(), 0, 1e15)),
        textColor: frameColorOk(s.textColor, ''),
        safe: { x: frameNumIn(safe.x, 190, 0, 1026 - w), y: frameNumIn(safe.y, 90, 0, 700 - h), w: w, h: h },
        slots: { big: slot('big'), small1: slot('small1'), small2: slot('small2') },
      }
    }
    // 整份框库净化：内置框强制只读（内容还原由前端做；宿主这里只保证"不许被改成非内置"）
    function framesSanitize(list, defId) {
      const arr = Array.isArray(list) ? list.slice(0, 50) : []
      const out = []
      for (let i = 0; i < arr.length; i++) {
        const f = frameSanitizeOne(arr[i], i)
        if (f.id === 'frame_classic') { f.builtin = true; f.name = '经典（内置）'; continue } // 内置框不进库（前端会补）
        out.push(f)
      }
      let def = String(defId == null ? '' : defId).slice(0, 64)
      if (!out.some((x) => x.id === def)) def = 'frame_classic'
      return { frames: out, defaultFrameId: def }
    }
    // items 里的"框引用 / 外观覆盖"：只保留已知形状的字段（逐字段白名单）
    function itemsSanitizeFrames(items) {
      const list = Array.isArray(items) ? items : []
      const cleanOne = (obj) => {
        if (!obj || typeof obj !== 'object') return obj
        const out = obj
        if (typeof out.frameId === 'string') out.frameId = out.frameId.slice(0, 64)
        else delete out.frameId
        const ov = out.frameOverride
        if (ov && typeof ov === 'object') {
          const keep = {}
          for (const slot of ['big', 'small1', 'small2']) {
            const raw = ov[slot]
            if (!raw || typeof raw !== 'object') continue
            const p = {}
            for (const k of ['bgOn', 'bg', 'bgAlpha', 'lineOn', 'line', 'lineW', 'lineAlpha', 'dashOn', 'dash', 'cap', 'join']) {
              if (Object.prototype.hasOwnProperty.call(raw, k)) p[k] = raw[k]
            }
            // 颜色/数值仍然过一遍校验，避免脏值写进配置
            const norm = frameSanitizeOne({ slots: { [slot]: { paint: p } } }, 0).slots[slot].paint
            const only = {}
            for (const k of Object.keys(p)) if (Object.prototype.hasOwnProperty.call(norm, k)) only[k] = norm[k]
            keep[slot] = only
          }
          if (Object.keys(keep).length) out.frameOverride = keep
          else delete out.frameOverride
        } else delete out.frameOverride
        return out
      }
      for (const it of list) {
        if (!it || typeof it !== 'object') continue
        cleanOne(it)
        if (it.kind === 'choice' && Array.isArray(it.options)) for (const o of it.options) { if (o) { cleanOne(o); if (o.item) cleanOne(o.item) } }
      }
      return list
    }
    function writeBubbleConfig(cfg) {
      const body = JSON.stringify(cfg, null, 2)
      for (const p of BUBBLE_FILE_CANDIDATES) {
        try { fs.writeFileSync(p, body, 'utf8'); return true } catch (err) {}
      }
      return false
    }

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble.json',
      handler: async (req, res) => {
        try {
          if (req.method === 'POST' || req.method === 'PUT') {
            const body = await readBodyMax(req, 512 * 1024)
            const parsed = JSON.parse(body)
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items) || !Array.isArray(parsed.lib)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid bubble config' }))
              return
            }
            // tapAdvance 仅接受布尔值。
            const itemsClean = itemsSanitizeFrames(parsed.items)
            const cfg = { v: 1, items: itemsClean, lib: parsed.lib, tapAdvance: parsed.tapAdvance === true }
            if (Array.isArray(parsed.frames)) {
              const fr = framesSanitize(parsed.frames, parsed.defaultFrameId)
              cfg.frames = fr.frames
              cfg.defaultFrameId = fr.defaultFrameId
            }
            writeBubbleConfig(cfg)
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify({ ok: true, config: cfg }))
            return
          }
          const cfg = loadBubbleConfig()
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, config: cfg }))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble-imgs.json',
      handler: (req, res) => {
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(bubbleImgPayload()))
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble-img-upload.json',
      handler: async (req, res) => {
        try {
          const body = await readBodyMax(req, 10 * 1024 * 1024)
          const parsed = JSON.parse(body)
          const action = parsed && parsed.action
          const index = readBubbleImgIndex()
          if (action === 'upload') {
            const name = String(parsed.name || '').trim().slice(0, 40) || ''
            const data = String(parsed.data || '')
            const m = /^data:image\/(png|gif);base64,([A-Za-z0-9+/=]+)$/.exec(data)
            if (!m) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
              return
            }
            const format = m[1] === 'gif' ? 'gif' : 'png'
            const buf = Buffer.from(m[2], 'base64')
            if (buf.length < 64 || buf.length > 8 * 1024 * 1024) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'image too large' }))
              return
            }
            const id = 'bimg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
            fs.writeFileSync(path.join(pickBubbleImgDir(), id + '.' + format), buf)
            index.images.push({ id, name, format, createdAt: Date.now() })
            writeBubbleImgIndex(index)
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(bubbleImgPayload()))
            return
          }
          if (action === 'delete') {
            const id = String(parsed.id || '')
            const img = index.images.find((x) => x.id === id)
            if (!img) {
              res.writeHead(404, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'image not found' }))
              return
            }
            index.images = index.images.filter((x) => x.id !== id)
            writeBubbleImgIndex(index)
            const ext = img.format === 'gif' ? 'gif' : 'png'
            try { fs.unlinkSync(path.join(pickBubbleImgDir(), id + '.' + ext)) } catch (err) {}
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(bubbleImgPayload()))
            return
          }
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: 'unknown action' }))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble-img.png',
      handler: (req, res) => {
        try {
          const id = bubbleImgIdFromUrl(req.url)
          // 1) 用户图库优先
          const index = readBubbleImgIndex()
          const img = index.images.find((x) => x.id === id)
          if (img) {
            const ext = img.format === 'gif' ? 'gif' : 'png'
            const bytes = fs.readFileSync(path.join(pickBubbleImgDir(), id + '.' + ext))
            res.writeHead(200, {
              'Content-Type': img.format === 'gif' ? 'image/gif' : 'image/png',
              'Cache-Control': 'no-store',
              'Content-Length': String(bytes.length),
            })
            res.end(bytes)
            return
          }
          // 2) 内置默认图回退(全新安装无用户图库时,泡泡序列引用的语义 id 也能出图)
          const def = DEFAULT_BUBBLE_IMGS.find((x) => x.id === id)
          if (def) {
            const bytes = loadBuiltinBubbleImgBytes(def)
            if (bytes) {
              res.writeHead(200, {
                'Content-Type': def.format === 'gif' ? 'image/gif' : 'image/png',
                'Cache-Control': 'no-store',
                'Content-Length': String(bytes.length),
              })
              res.end(bytes)
              return
            }
          }
          throw new Error('bad image id')
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('bubble image unavailable')
        }
      },
    }))

          disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/widget.js',
      handler: (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(loadWidgetJs())
      },
    }))
    const resolveSocialKey = async () => (await ctx.credentials.resolve('DEEPSEEK_API_KEY'))?.value || process.env.DEEPSEEK_API_KEY
    const activity = activityStore(DSH_HOME)
    const socialRequest=actionRequest(fetch)
    const browse = feedReader(socialRequest, { profile, activity })
    const secret = async name => (await ctx.credentials.resolve(name))?.value || ''
    const {life,wakeChat,adapters,routes}=startPluginServices({
      profile,activity,browse,request:socialRequest,secret,resolveKey:resolveSocialKey,readBody:readBodyMax,
    })
    for (const route of routes) disposers.push(registerRoute(route))
    const runner = activityRunner({ profile, store:activity, browse, life, request:socialRequest, wakeChat,
      reviewInterests:dailyInterestReview({profile,activity,request:socialRequest,resolveKey:resolveSocialKey}),
      refreshSignature: dailySignature({ profile, activity, request:socialRequest, resolveKey: resolveSocialKey }),
      adapters, generate:replyGenerator(resolveSocialKey,socialRequest) })
    disposers.push(runner.stop)
    const channelStatus=bindChannels(profile,adapters,runner,disposers)
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/social-settings.js',
      handler: (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(fs.readFileSync(path.join(PACKAGE_ROOT, 'assets/social-settings.js')))
      },
    }))
    function socialAsset(filename, contentType) {
      return (_req, res) => {
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' })
        res.end(fs.readFileSync(path.join(PACKAGE_ROOT, filename)))
      }
    }
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/social-ui.css', handler: socialAsset('assets/social-ui.css', 'text/css; charset=utf-8'),
    }))
    for (const plugin of plugins) {
      for (const asset of plugin.assets ?? []) {
        const handler=typeof asset.file==='string'?socialAsset(asset.file,asset.type):(req,res)=>{
          const file=asset.file(new URL(req.url,'http://localhost').searchParams)
          if (!file) {res.writeHead(404);res.end();return}
          socialAsset(file,asset.type)(req,res)
        }
        const route={kind:'exact',path:'/dsh-whale/'+asset.name,handler}
        disposers.push(registerRoute(route))
      }
    }
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/social-ui.js', handler: socialAsset('assets/social-ui.js', 'application/javascript; charset=utf-8'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/whale-personality.js', handler: socialAsset('assets/whale-personality.js', 'application/javascript; charset=utf-8'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/whale-activity.js', handler: socialAsset('assets/whale-activity.js', 'application/javascript; charset=utf-8'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/persona-markdown.js', handler: socialAsset('assets/persona-markdown.js', 'application/javascript; charset=utf-8'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/social-browser.js', handler: socialAsset('assets/social-browser.js', 'application/javascript; charset=utf-8'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/avatar.png', handler: socialAsset('icon.png', 'image/png'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/sleep-moon.webp', handler: socialAsset('assets/sleep/moon.webp','image/webp'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/sleep-rice.webp', handler: socialAsset('assets/sleep/rice.webp','image/webp'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/sleep-tail.webp', handler: socialAsset('assets/sleep/tail.webp','image/webp'),
    }))
    disposers.push(registerRoute({
      kind: 'exact', path: '/dsh-whale/social-settings.json',
      handler: settingsHandler({ store: profile, accounts: connections(ctx.credentials, resolveSocialKey, fetch, profile), readBody: readBodyMax, activity, life, learned: browse.learned, channelStatus:() => channelStatus, qqStatus:() => channelStatus.qq, cleanReadings:readingCleanup(DSH_HOME),resolveKey:resolveSocialKey,request:socialRequest }),
    }))
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/social.json',
      handler: socialHandler({
        readBody: readBodyMax, profile, request:socialRequest, resolveKey: resolveSocialKey, browse,
      }),
    }))

    disposers.push(ctx.webServer.tapIndex((html) => {
      if (html.indexOf('/dsh-whale/widget.js') !== -1) return html
      const tag = '<script defer src="/dsh-whale/widget.js"></script>'
      if (html.indexOf('</body>') !== -1) return html.replace('</body>', tag + '</body>')
      return html + tag
    }))

    // 为 Electron 客户端注册挂件入口。

    ctx.effect(() => () => {
      for (const d of disposers) {
        try { d() } catch (err) {}
      }
    })
    }) // ← 结束 root.inject(['webServer','credentials','connection'], cb)
  },
}
