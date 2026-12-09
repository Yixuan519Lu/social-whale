import { feeds } from './whale-plugins.mjs'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { ProfileError } from './whale-profile.mjs'
import { calendarDay } from './whale-routine.mjs'

const require = createRequire(import.meta.url)
const scopes = {
  manual: { file:'whale-social.sqlite', table:'reading' },
  background: { file:'whale-activity.sqlite', table:'finds' },
  group: { file:'whale-activity.sqlite', table:'qq_reads' },
  groupVideo: { file:'whale-activity.sqlite', table:'qq_viewings' },
  discussed: { file:'whale-activity.sqlite', table:'private_discussions' },
  video: { file:'whale-activity.sqlite', table:'life_watch' },
}
const pageSize = 50
const stale = () => new ProfileError('所选条目已变动，请重新选择', 409)

function interestRemoval(db,schema) {
  if (!schema || !db.prepare('SELECT 1 FROM '+schema+".sqlite_master WHERE type='table' AND name='interest_notes'").get()) return ()=>{}
  const remove=db.prepare('DELETE FROM '+schema+'.interest_notes WHERE source=? AND id=?')
  return (scope,row)=>{
    const source=scope==='video'?'video':feeds[row.platform]?.excerpts?.[scope]
    if (source) remove.run(source,row.itemId)
  }
}

function clearVideo(db, bvid) {
  // A retained conclusion may have been inferred from both this video and other videos.
  const topics = 'SELECT topic FROM life_memory WHERE bvid=?'
  db.prepare("UPDATE life_watch SET report=json_set(report,'$.memory','') WHERE bvid IN (SELECT bvid FROM life_memory WHERE topic IN (" + topics + '))').run(bvid)
  db.prepare("UPDATE life_memory SET thought='' WHERE topic IN (" + topics + ')').run(bvid)
  db.prepare('DELETE FROM life_memory WHERE bvid=?').run(bvid)
  // Retain only delivery bookkeeping so a later rediscovery cannot send twice or reset the daily quota.
  db.prepare("UPDATE life_share SET title='',reason='',aid='',owner='',receipt='',status='已清理' WHERE bvid=?").run(bvid)
}

function readFields(scope) {
  const video = scope === 'video'
  return 'rowid AS rowKey,at,title,' + (video ? "'bili'" : 'platform') + ' AS platform,' +
    (video ? 'bvid' : 'id') + ' AS itemId' + (['group','groupVideo'].includes(scope) ? ',appId,"group" AS groupId' : '')
}

function validSelection(selected) {
  return Array.isArray(selected) && selected.length > 0 && selected.length <= pageSize &&
    selected.every(k => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)) && new Set(selected).size === selected.length
}

function dayReadings(dir, {action, day, selected, page = 0}) {
  if (!calendarDay(day) || !Number.isSafeInteger(page) || page < 0) throw new ProfileError('请选择有效日期')
  const deleting = action === 'deleteReadCleanup'
  if (deleting && !validSelection(selected)) throw new ProfileError('请勾选要删除的条目')
  const files = [...new Set(Object.values(scopes).map(s => s.file))].filter(file => existsSync(path.join(dir, file)))
  if (!files.length) {
    if (deleting) throw stale()
    return {rows:[], hasMore:false}
  }
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(dir, files[0]), {readOnly:!deleting})
  try {
    db.exec('PRAGMA busy_timeout=3000')
    if (files[1]) db.prepare('ATTACH DATABASE ? AS other').run(path.join(dir, files[1]))
    // One snapshot for the two files, including validation and deletion of every selected copy.
    db.exec(deleting ? 'BEGIN IMMEDIATE' : 'BEGIN')
    const start = Date.parse(day + 'T00:00:00+08:00')
    const items = new Map()
    for (const [scope, {file, table}] of Object.entries(scopes)) {
      if (!files.includes(file)) continue
      const schema = file === files[0] ? 'main' : 'other'
      if (!db.prepare('SELECT 1 FROM '+schema+".sqlite_master WHERE type='table' AND name=?").get(table)) continue
      const from = schema + '.' + table
      const rows = db.prepare('SELECT '+readFields(scope)+' FROM '+from+' WHERE at >= ? AND at < ? ORDER BY rowid').iterate(start, start+86400000)
      for (const row of rows) {
        const id = JSON.stringify([row.platform, row.itemId])
        if (!items.has(id)) items.set(id, {id, platform:row.platform, at:row.at, title:row.title, copies:[]})
        const item = items.get(id)
        if (row.at > item.at) { item.at = row.at; item.title = row.title }
        item.copies.push({scope,from,row})
      }
    }
    const sorted = [...items.values()].sort((a,b) => b.at-a.at || a.id.localeCompare(b.id))
    for (const item of sorted) item.key = createHash('sha256').update(JSON.stringify([day,item.copies.map(({scope,row}) => [scope,row])])).digest('hex')
    if (!deleting) {
      const offset = page*pageSize
      const rows = sorted.slice(offset,offset+pageSize).map(({key,title,at,platform})=>({key,title,at,platform}))
      return {rows,hasMore:offset+pageSize<sorted.length}
    }
    const keys = new Set(selected)
    const chosen = sorted.filter(item => keys.has(item.key))
    if (chosen.length !== keys.size) throw stale()
    const activityIndex=files.indexOf(scopes.video.file)
    const forget=interestRemoval(db,['main','other'][activityIndex])
    let removedVideo = false
    for (const item of chosen) {
      for (const {scope,from,row} of item.copies) {
        forget(scope,row)
        if (scope === 'video') { clearVideo(db,row.itemId); removedVideo = true }
        db.prepare('DELETE FROM '+from+' WHERE rowid=?').run(row.rowKey)
      }
    }
    db.exec('COMMIT')
    return {deleted:chosen.length, removedVideo}
  } finally { db.close() }
}

export function readingCleanup(dir) {
  return function clean(input) {
    const {action, scope, platform='all', dayFrom='', dayTo='', keyword='', page=0, selected} = input
    if (action !== 'deleteReadCleanup' && action !== 'previewReadCleanup') throw new ProfileError('未知清理操作')
    if (Object.hasOwn(input, 'day')) return dayReadings(dir, input)
    if (!Object.hasOwn(scopes,scope) || (platform!=='all' && !Object.hasOwn(feeds,platform)) ||
        typeof keyword !== 'string' || keyword.length > 120 ||
        ![dayFrom,dayTo].every(d=>d === '' || calendarDay(d)) || (dayFrom && dayTo && dayFrom>dayTo) ||
        !Number.isSafeInteger(page) || page<0 || page>100000) throw new ProfileError('请检查记录类型、日期和标题')
    const deleting = action === 'deleteReadCleanup'
    if (deleting && !validSelection(selected)) throw new ProfileError('请先预览并勾选要删除的记录')
    const spec = scopes[scope]
    const file = path.join(dir,spec.file)
    const empty = () => { if (deleting) throw stale(); return {rows:[],hasMore:false} }
    if (!existsSync(file)) return empty()
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(file, {readOnly:!deleting})
    try {
      let schema='main'
      if (deleting && scope==='manual' && existsSync(path.join(dir,scopes.video.file))) {
        db.prepare('ATTACH DATABASE ? AS activity').run(path.join(dir,scopes.video.file))
        schema='activity'
      }
      db.exec('PRAGMA busy_timeout=3000')
      if (deleting) db.exec('BEGIN IMMEDIATE')
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(spec.table)) return empty()
      const video = scope==='video'
      const channel = video ? "'bili'" : 'platform'
      const terms = [], params = []
      function filter(sql,value) { terms.push(sql); params.push(value) }
      if (platform!=='all') filter(channel+'=?',platform)
      if (dayFrom) filter('at>=?',Date.parse(dayFrom+'T00:00:00+08:00'))
      if (dayTo) filter('at<?',Date.parse(dayTo+'T00:00:00+08:00')+86400000)
      if (keyword.trim()) filter('instr(lower(title),lower(?))>0',keyword.trim())
      const fields = readFields(scope)
      const where = terms.length ? ' WHERE '+terms.join(' AND ') : ''
      const matches = db.prepare('SELECT '+fields+' FROM '+spec.table+where+' ORDER BY at DESC,rowid DESC LIMIT ? OFFSET ?')
        .all(...params,pageSize+1,page*pageSize)
      const rows = matches.slice(0,pageSize).map(r=>({...r,key:createHash('sha256').update(JSON.stringify([scope,r])).digest('hex')}))
      if (!deleting) return { rows:rows.map(({key,title,at,platform})=>({key,title,at,platform})), hasMore:matches.length>pageSize }
      const chosen = rows.filter(r=>selected.includes(r.key))
      if (chosen.length!==selected.length) throw stale()
      const remove = db.prepare('DELETE FROM '+spec.table+' WHERE rowid=?')
      const forget=interestRemoval(db,schema)
      for (const r of chosen) {
        forget(scope,r)
        if (video) clearVideo(db,r.itemId)
        remove.run(r.rowKey)
      }
      db.exec('COMMIT')
      return {deleted:chosen.length}
    } finally { db.close() }
  }
}
