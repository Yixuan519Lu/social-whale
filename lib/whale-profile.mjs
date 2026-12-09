import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

import { platforms } from './social-platforms.mjs'
import { pluginById, channels, enabled, generation, validOption } from './whale-plugins.mjs'
import { defaultRoutine, timeWindows, sleepWindow, validDailyVideos, maxDailyVideos } from './whale-routine.mjs'
import { personaLimit, personaTemplate, setTonePreference, tonePreference } from './whale-persona.mjs'
import { qqGrant, qqRoles, validQQScope } from './qq-permissions.mjs'

import { ProfileError } from './profile-error.mjs'
import { uniqueTags, splitTags } from './reading-tags.mjs'
export { ProfileError } from './profile-error.mjs'
const defaultSignatureStyle = '用自然的普通话写一句短签名。挑一个让本鲸好奇的小细节，偶尔流露一点小得意。'

export function defaults() {
  return {
    version: 1, revision: 0, persona: { name: '小鲸鱼', markdown: personaTemplate },
    platforms: Object.fromEntries(Object.keys(platforms).map(id => [id, { interests: '', drafts: true }])),
    memories: [], signatureStyle: defaultSignatureStyle,
    routine: { ...defaultRoutine },
    shareRevision: 0,
    plugins:{},roaming:Object.fromEntries(Object.keys(platforms).map(id=>[id,0])),
    qqGrants: [],
    activity: { roam:0,...Object.fromEntries(channels.map(p=>[p.id,0])) },
  }
}
function field(value, max, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max) throw new ProfileError('请检查必填内容和长度')
  return value.trim()
}
export function requirePlatform(id) {
  if (typeof id !== 'string' || !Object.hasOwn(platforms, id)) throw new ProfileError('未知平台')
  return platforms[id]
}

export function readStoredProfile(db) {
  const row = db.prepare('SELECT data FROM profile WHERE id = 1').get()
  if (!row) return defaults()
  const saved = JSON.parse(row.data)
  if (saved.version !== 1 || !Number.isSafeInteger(saved.revision) || !saved.persona || !Array.isArray(saved.memories)) {
    throw new ProfileError('人格存档格式无法读取', 500)
  }
  const base = defaults()
  const qqGrants = (saved.qqGrants ?? []).map(grant => grant.role === 'browse'
    ? { ...grant, role: 'chat', token: 'chat-' + grant.token } : grant)
  const {voice, ...persona} = {...base.persona, ...saved.persona}
  if (voice) {
    const existing = tonePreference(persona.markdown)
    if (existing !== voice) persona.markdown = setTonePreference(persona.markdown, [existing,voice].filter(Boolean).join('\n'))
  }
  return { ...base, ...saved, activity:{...base.activity,...saved.activity}, roaming:{...base.roaming,bili:saved.activity?.roam || 0,tieba:saved.activity?.roam || 0,...saved.roaming},signatureStyle:saved.signatureStyle || defaultSignatureStyle, qqGrants, persona,
    routine: { ...base.routine, ...saved.routine, dailyVideos:saved.routine?.dailyVideos ?? timeWindows(saved.routine?.windows)?.length ?? base.routine.dailyVideos },
    platforms: { ...base.platforms, ...saved.platforms } }
}

export function profileStore(dir) {
  const sleepListeners=new Set()
  const pluginListeners=new Set()
  function onSleepChange(fn) {
    sleepListeners.add(fn)
    return ()=>sleepListeners.delete(fn)
  }
  const file = path.join(dir, 'whale-social.sqlite')
  const require = createRequire(import.meta.url)
  function open() {
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL)')
      return db
    } catch (err) { db.close(); throw err }
  }
  function read() {
    if (!fs.existsSync(file)) return defaults()
    const db = open()
    try { return readStoredProfile(db) } finally { db.close() }
  }
  function recent(limit = 200, platform, since = 0, until = Number.MAX_SAFE_INTEGER) {
    if (!fs.existsSync(file)) return []
    const db = open()
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reading'").get()) return []
      if (platform) return db.prepare('SELECT * FROM reading WHERE platform=? AND at>=? AND at<? ORDER BY at DESC, rowid DESC LIMIT ?').all(platform,since,until,limit)
      return db.prepare('SELECT * FROM reading WHERE at>=? AND at<? ORDER BY at DESC, rowid DESC LIMIT ?').all(since, until, limit)
    } finally { db.close() }
  }
  function recordRead(platform, item, { summary = '', opinion = '' } = {}) {
    fs.mkdirSync(dir, { recursive: true })
    const db = open()
    try {
      db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS reading (platform TEXT, id TEXT, title TEXT, author TEXT, at INTEGER, PRIMARY KEY(platform,id))')
      const columns = new Set(db.prepare('PRAGMA table_info(reading)').all().map(col => col.name))
      for (const field of ['topic', 'description', 'url', 'summary', 'opinion']) {
        if (!columns.has(field)) db.exec("ALTER TABLE reading ADD COLUMN " + field + " TEXT NOT NULL DEFAULT ''")
      }
      db.exec('CREATE INDEX IF NOT EXISTS reading_time ON reading(at); CREATE INDEX IF NOT EXISTS reading_platform_time ON reading(platform,at)')
      db.prepare(`INSERT INTO reading(platform,id,title,author,at,topic,description,url,summary,opinion) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(platform,id) DO UPDATE SET title=excluded.title, author=excluded.author, at=excluded.at,
        topic=excluded.topic, description=excluded.description, url=excluded.url,
        summary=coalesce(nullif(excluded.summary,''),reading.summary), opinion=coalesce(nullif(excluded.opinion,''),reading.opinion)`)
        .run(platform, item.id, item.title, item.author || '', Date.now(), item.topic || '', (item.description || '').slice(0, 1600),
          item.url || '', summary.slice(0, 2400), opinion.slice(0, 2400))
      db.exec('DELETE FROM reading WHERE rowid NOT IN (SELECT rowid FROM reading ORDER BY at DESC, rowid DESC LIMIT 5000); COMMIT')
    } finally { db.close() }
  }
  function update(input, actor) {
    if (actor) throw new ProfileError('请从 DSH 设置页修改配置', 403)
    fs.mkdirSync(dir, { recursive: true })
    const db = open()
    try {
      db.exec('BEGIN IMMEDIATE')
      const state = readStoredProfile(db)
      if (input.revision !== state.revision && input.action !== 'remember') throw new ProfileError('配置已更新，请重新载入后再保存', 409)
      switch (input.action) {
        case 'plugin': {
          const id=input.id
          if (!pluginById.has(id) || typeof input.enabled!=='boolean') throw new ProfileError('未知插件或开关值')
          if (enabled(state,id)!==input.enabled) {
            state.plugins[id]={...state.plugins[id],enabled:input.enabled,generation:generation(state,id)+1}
            if (id==='bili') state.shareRevision++
            if (input.enabled && state.activity[id]) state.activity[id]=Date.now()
          }
          break
        }
        case 'pluginOption': {
          const descriptor=pluginById.get(input.id)?.fields?.find(f=>f.key===input.key)
          if (!descriptor || !validOption(descriptor,input.value)) throw new ProfileError('无效的插件设置')
          const entry=state.plugins[input.id] ?? {}
          state.plugins[input.id]={...entry,options:{...entry.options,[input.key]:input.value}}
          break
        }
        case 'roaming': {
          if (!Object.hasOwn(state.roaming,input.platform) || typeof input.enabled!=='boolean') throw new ProfileError('未知浏览平台')
          const id=input.platform
          if (id==='bili' && !!state.roaming[id]!==input.enabled) state.shareRevision++
          state.roaming[id]=input.enabled ? state.roaming[id] || Date.now() : 0
          state.activity.roam=Math.max(...Object.values(state.roaming))
          break
        }
        case 'routine': {
          const { windows, vision, share, channel, owner } = input
          const dailyVideos=input.dailyVideos===undefined?state.routine.dailyVideos:input.dailyVideos
          if (!validDailyVideos(dailyVideos)) throw new ProfileError('每日自动观影上限应为 0 到 '+maxDailyVideos+' 的整数')
          if (!timeWindows(windows) || typeof vision!=='boolean' || typeof share!=='boolean' || !['dm','at'].includes(channel) ||
              typeof owner!=='string' || (owner!=='' && !/^[1-9]\d{0,18}$/.test(owner))) throw new ProfileError('请检查作息时段、分享方式和主人 UID')
          if (share !== state.routine.share || channel !== state.routine.channel || owner !== state.routine.owner) state.shareRevision++
          state.routine = { ...state.routine, windows:windows.trim(),dailyVideos,vision,share,channel,owner }
          break
        }
        case 'chatSleep': {
          if (!sleepWindow(input.sleep)) throw new ProfileError('请填写不同的入睡和起床时间，例如 23:00-08:00')
          state.routine.sleep = input.sleep
          break
        }
        case 'qqGrant': {
          if (!validQQScope(input) || typeof input.role !== 'string' || !Object.hasOwn(qqRoles, input.role)) throw new ProfileError('请核对 QQ 机器人、群、成员 ID 和权限')
          const old = qqGrant(state, input)
          if (old.role === input.role) return state
          state.qqGrants = state.qqGrants.filter(row => row !== old)
          state.qqGrants.push({ appId: input.appId, group: input.group, member: input.member,
            role: input.role, token: randomUUID(), since: Date.now() })
          break
        }
        case 'pauseReplies':
          for (const {id} of channels) state.activity[id] = 0
          break
        case 'activity': {
          if (!Object.hasOwn(defaults().activity, input.channel) || typeof input.enabled !== 'boolean') throw new ProfileError('后台开关无效')
          if (input.enabled && state.platforms[input.channel]?.drafts===false) {
            throw new ProfileError('请先勾选并保存'+platforms[input.channel].label+'的发言草稿权限，再开启接话。')
          }
          if (input.channel === 'roam') {
            if (input.enabled !== Boolean(state.roaming.bili)) state.shareRevision++
            for (const id of Object.keys(state.roaming)) state.roaming[id]=input.enabled?state.roaming[id] || Date.now():0
          }
          state.activity[input.channel] = input.enabled ? state.activity[input.channel] || Date.now() : 0
          break
        }
        case 'persona':
          if (input.name === undefined && input.voice === undefined) throw new ProfileError('请填写昵称或语气')
          if (input.name !== undefined) state.persona.name = field(input.name, 32)
          if (input.voice !== undefined) {
            state.persona.markdown = field(setTonePreference(state.persona.markdown, field(input.voice, 500, true)), personaLimit)
          }
          break
        case 'signatureStyle':
          state.signatureStyle = field(input.value, 240, true) || defaultSignatureStyle
          break
        case 'personaDocument':
          if (input.name !== undefined) state.persona.name = field(input.name, 32)
          state.persona.markdown = field(input.markdown, personaLimit)
          break
        case 'platform':
          requirePlatform(input.platform)
          if (typeof input.drafts !== 'boolean') throw new ProfileError('发言模式无效')
          if (input.platform === 'bili' && state.routine.channel === 'at' && state.platforms.bili.drafts !== input.drafts) state.shareRevision++
          if (input.drafts && !state.platforms[input.platform].drafts && state.activity[input.platform]) {
            state.activity[input.platform]=Date.now()
          }
          {
            const interests=field(input.interests,160,true)
            state.readingTags=uniqueTags([...(state.readingTags || []),...splitTags(state.platforms[input.platform].interests),...splitTags(interests)])
            state.platforms[input.platform]={interests,drafts:input.drafts}
          }
          break
        case 'remember': {
          requirePlatform(input.platform)
          const rule = field(input.rule, 180)
          const source = field(input.source, 200)
          if (state.memories.some(m => m.platform === input.platform && m.rule === rule)) return state
          if (state.memories.length >= 60) throw new ProfileError('记忆已满，请先移除旧规则')
          state.memories.push({ id: randomUUID(), platform: input.platform, rule, source, date: new Date().toISOString() })
          break
        }
        case 'forget':
          state.memories = state.memories.filter(m => m.id !== input.id)
          break
        default: throw new ProfileError('未知设置操作')
      }
      state.revision++
      db.prepare('INSERT OR REPLACE INTO profile (id, data) VALUES (1, ?)').run(JSON.stringify(state))
      db.exec('COMMIT')
      if (input.action==='chatSleep') for (const notify of sleepListeners) notify(state.routine.sleep)
      if (['plugin','pluginOption','roaming','activity'].includes(input.action)) for (const notify of pluginListeners) notify()
      return state
    } finally {
      db.close()
    }
  }
  function accountTable(fn) {
    fs.mkdirSync(dir,{recursive:true})
    const db=open()
    try {
      db.exec('CREATE TABLE IF NOT EXISTS account_verification (platform TEXT PRIMARY KEY, binding TEXT NOT NULL, result TEXT NOT NULL)')
      return fn(db)
    } finally { db.close() }
  }
  function accountVerification(platform,binding) {
    return accountTable(db=>{
      const row=db.prepare('SELECT result FROM account_verification WHERE platform=? AND binding=?').get(platform,binding)
      return row && JSON.parse(row.result)
    })
  }
  function saveAccountVerification(platform,binding,result) {
    accountTable(db=>db.prepare('INSERT OR REPLACE INTO account_verification (platform,binding,result) VALUES (?,?,?)')
      .run(platform,binding,JSON.stringify(result)))
  }
  function clearAccountVerification(platform) {
    accountTable(db=>db.prepare('DELETE FROM account_verification WHERE platform=?').run(platform))
  }
  return { read, update, recent, recordRead, onSleepChange, onPluginChange(fn){pluginListeners.add(fn);return ()=>pluginListeners.delete(fn)}, accountVerification, saveAccountVerification, clearAccountVerification }
}
