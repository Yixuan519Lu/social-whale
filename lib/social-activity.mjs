import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { rankItems } from './social.mjs'
import { initializeHistory, privateTurn, wakeLetters, threadDigest } from './private-history.mjs'
import { contextLimits } from './chat-context.mjs'
import { initLife, lifeStore } from './whale-life-store.mjs'
import { whaleActions, replyLimit24h } from './whale-actions.mjs'
import { initInterestLearning, interestStore } from './interest-learning.mjs'
import { plugins, pluginById, feeds, roamSince, pluginJobs, pluginOptions } from './whale-plugins.mjs'

const require = createRequire(import.meta.url)
const minute = 60_000
function enabledSince(settings, channel) {
  return settings.platforms[channel]?.drafts === false ? 0 : settings.activity[channel]
}

export function activityStore(dir) {
  let db
  function open() {
    if (db) return db
    fs.mkdirSync(dir, { recursive: true })
    const { DatabaseSync } = require('node:sqlite')
    const conn = new DatabaseSync(path.join(dir, 'whale-activity.sqlite'))
    try {
      conn.exec(`PRAGMA busy_timeout=3000;
        CREATE TABLE IF NOT EXISTS clock (id TEXT PRIMARY KEY, at INTEGER, status TEXT);
        CREATE TABLE IF NOT EXISTS signature (id INTEGER PRIMARY KEY, day TEXT NOT NULL, text TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS signature_history (day TEXT PRIMARY KEY, text TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS plugin_collection (plugin TEXT NOT NULL, scope TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY(plugin,scope,item));
        CREATE TABLE IF NOT EXISTS plugin_round (plugin TEXT NOT NULL, scope TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(plugin,scope));
        CREATE TABLE IF NOT EXISTS finds (platform TEXT, id TEXT, title TEXT, description TEXT, url TEXT, at INTEGER, PRIMARY KEY(platform,id));
        CREATE TABLE IF NOT EXISTS qq_registrations (appId TEXT, "group" TEXT, member TEXT, label TEXT, at INTEGER, PRIMARY KEY(appId,"group",member));
        CREATE TABLE IF NOT EXISTS qq_reads (appId TEXT, "group" TEXT, platform TEXT, id TEXT, title TEXT, description TEXT, url TEXT, at INTEGER, PRIMARY KEY(appId,"group",platform,id));
        CREATE TABLE IF NOT EXISTS replies (channel TEXT, id TEXT, scope TEXT, at INTEGER, state TEXT, incoming TEXT, outgoing TEXT, PRIMARY KEY(channel,id));`)
      conn.exec('BEGIN IMMEDIATE')
      for (const table of ['finds', 'qq_reads']) {
        if (!conn.prepare('PRAGMA table_info(' + table + ')').all().some(col => col.name === 'topic')) {
          conn.exec("ALTER TABLE " + table + " ADD COLUMN topic TEXT NOT NULL DEFAULT ''")
        }
      }
      if (!conn.prepare('PRAGMA table_info(finds)').all().some(c=>c.name==='origin')) conn.exec("ALTER TABLE finds ADD COLUMN origin TEXT NOT NULL DEFAULT ''")
      initializeHistory(conn)
      if (!conn.prepare('PRAGMA table_info(replies)').all().some(c=>c.name==='mentions')) conn.exec("ALTER TABLE replies ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]'")
      conn.exec(`CREATE TABLE IF NOT EXISTS qq_viewings(appId TEXT,"group" TEXT,platform TEXT,id TEXT,title TEXT,at INTEGER,report TEXT,PRIMARY KEY(appId,"group",platform,id))`)
      initLife(conn)
      initInterestLearning(conn)
      conn.exec('CREATE INDEX IF NOT EXISTS finds_time ON finds(at); CREATE INDEX IF NOT EXISTS finds_platform_time ON finds(platform,at); CREATE INDEX IF NOT EXISTS qq_reads_time ON qq_reads(appId,"group",at); CREATE INDEX IF NOT EXISTS replies_time ON replies(at)')
      conn.exec('COMMIT')
      db = conn
      return db
    } catch (err) { conn.close(); throw err }
  }
  function snapshot(includeFinds = true) {
    if (!db && !fs.existsSync(path.join(dir, 'whale-activity.sqlite'))) return { finds: [], jobs: [], replies: [] }
    const conn = open()
    const cutoff = Date.now() - 2 * minute
    conn.prepare("UPDATE replies SET state='已中断' WHERE state='处理中' AND at < ?").run(cutoff)
    conn.prepare("UPDATE replies SET state='发送待核实' WHERE state='发送中' AND at < ?").run(cutoff)
    conn.prepare('DELETE FROM replies WHERE at < ?').run(Date.now() - 180 * 86400000)
    return {
      finds: includeFinds ? conn.prepare('SELECT * FROM finds ORDER BY at DESC LIMIT 200').all() : [],
      jobs: conn.prepare('SELECT * FROM clock ORDER BY id').all(),
      replies: conn.prepare('SELECT channel, at, state FROM replies ORDER BY at DESC LIMIT 15').all(),
    }
  }
  function due(id, period, now) {
    return Boolean(open().prepare(`INSERT INTO clock VALUES (?, ?, '运行中') ON CONFLICT(id) DO UPDATE SET at=excluded.at,status=excluded.status
      WHERE clock.at <= excluded.at - ?`).run(id, now, period).changes)
  }
  function reserve(event, now) {
    const conn = open()
    conn.exec('BEGIN IMMEDIATE')
    try {
      conn.prepare('DELETE FROM replies WHERE at < ?').run(now - 180 * 86400000)
      const result = conn.prepare(`INSERT OR IGNORE INTO replies
        SELECT ?, ?, ?, ?, '处理中', ?, '', '[]' WHERE
        (SELECT count(*) FROM replies WHERE at > ?) < ? AND
        (SELECT count(*) FROM replies WHERE state IN ('处理中','发送中') AND at > ?) < 2 AND
        NOT EXISTS (SELECT 1 FROM replies WHERE channel=? AND scope=? AND at > ?)`)
        .run(event.channel, event.id, event.scope, now, event.text.slice(0, 1200), now - 86400000, replyLimit24h, now - 2 * minute, event.channel, event.scope, now - 5000)
      conn.exec('COMMIT')
      return Boolean(result.changes)
    } catch (err) { conn.exec('ROLLBACK'); throw err }
  }
  function readRound(plugin,scope) {
    const row=open().prepare('SELECT data FROM plugin_round WHERE plugin=? AND scope=?').get(plugin,scope)
    return row ? JSON.parse(row.data) : null
  }
  return {
    snapshot, due, reserve, readRound,
    updateRound(plugin,scope,transition,{withMarket=false}={}) {
      if (withMarket && scope==='market') throw Error('玩家存档和市场必须独立')
      const conn=open()
      conn.exec('BEGIN IMMEDIATE')
      try {
        const {state,marketState,result}=transition(readRound(plugin,scope),withMarket ? readRound(plugin,'market') : undefined)
        if (marketState && !withMarket) throw Error('该事务没有申请市场存档')
        if (state || marketState) {
          const write=conn.prepare('INSERT OR REPLACE INTO plugin_round VALUES(?,?,?)')
          if (state) write.run(plugin,scope,JSON.stringify(state))
          if (marketState) write.run(plugin,'market',JSON.stringify(marketState))
        }
        conn.exec('COMMIT')
        return result
      } catch (err) {conn.exec('ROLLBACK');throw err}
    },
    collection(plugin,scope) {
      return {
        add(item) {return Boolean(open().prepare('INSERT OR IGNORE INTO plugin_collection VALUES (?,?,?)').run(plugin,scope,item).changes)},
        list() {return open().prepare('SELECT item FROM plugin_collection WHERE plugin=? AND scope=? ORDER BY item').all(plugin,scope).map(row=>row.item)},
      }
    },
    life: lifeStore(open,feeds.bili?.shareLimit ?? 0),
    interests:interestStore(open),
    publicContext(event) {
      if (event.channel==='tieba' && event.tid)
        return open().prepare("SELECT title,description,'帖子简介' AS kind FROM finds WHERE platform='tieba' AND id=?").all(event.tid)
      if (event.channel==='bili' && event.oid && event.root)
        return open().prepare("SELECT title,reason AS description,'鲸鱼在本评论串公开分享过的话' AS kind FROM life_share WHERE aid=? AND receipt=? AND channel='at' AND status='平台已接收'").all(event.oid,event.root)
      return []
    },
    discussions(token,start,end) {
      return open().prepare('SELECT platform,id,title,at FROM private_discussions WHERE thread=? AND at>=? AND at<? ORDER BY at').all(threadDigest(token),start,end)
    },
    groupReport({appId,group},id) {
      const row=open().prepare('SELECT report FROM qq_viewings WHERE appId=? AND "group"=? AND platform=\'bili\' AND id=?').get(appId,group,id)
      return row && JSON.parse(row.report)
    },
    saveGroupReport({appId,group},report,at) {
      const db=open()
      db.prepare('INSERT OR IGNORE INTO qq_viewings VALUES(?,?,?,?,?,?,?)').run(appId,group,'bili',report.bvid,report.title,at,JSON.stringify(report))
      db.prepare('DELETE FROM qq_viewings WHERE appId=? AND "group"=? AND rowid IN (SELECT rowid FROM qq_viewings WHERE appId=? AND "group"=? ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 2000)').run(appId,group,appId,group)
    },
    groupViewings({appId,group},start,end) {
      return open().prepare('SELECT at,report FROM qq_viewings WHERE appId=? AND "group"=? AND at>=? AND at<? ORDER BY at DESC LIMIT 6')
        .all(appId,group,start,end).map(row=>({...JSON.parse(row.report),at:row.at}))
    },
    groupDiscussions(event,start=0,end=Number.MAX_SAFE_INTEGER) {
      return open().prepare(`WITH ranked AS (SELECT r.at,r.rowid AS turn,j.key AS ordinal,j.value AS ref,
        row_number() OVER (PARTITION BY j.value->>'platform',j.value->>'id' ORDER BY r.at DESC,r.rowid DESC,j.key) AS n
        FROM replies r,json_each(r.mentions) j WHERE r.channel='qq' AND r.scope=? AND r.state='已发送' AND r.at>=? AND r.at<?)
        SELECT ref,at FROM ranked WHERE n=1 ORDER BY at DESC,turn DESC,ordinal LIMIT 100`).all(event.scope,start,end).map(r=>({...JSON.parse(r.ref),at:r.at}))
    },
    privateTurn(body, turn, now, options) { return privateTurn(open(), body, turn, now, options) },
    wakeLetters(turn, now, awake) { return wakeLetters(open(),turn,now,awake) },
    recentFinds(platform, limit = 250,since=0) { return open().prepare('SELECT * FROM finds WHERE platform=? AND at>=? ORDER BY at DESC,rowid DESC LIMIT ?').all(platform,since,limit) },
    findsSince(at, until = Number.MAX_SAFE_INTEGER) { return open().prepare('SELECT * FROM finds WHERE at>=? AND at<? ORDER BY at DESC').all(at,until) },
    signatureHistory(limit = 12) { return open().prepare('SELECT day,text FROM signature_history ORDER BY day DESC LIMIT ?').all(limit) },
    signature() { return open().prepare('SELECT day, text FROM signature WHERE id=1').get() },
    claimSignature(day) {
      return Boolean(open().prepare(`INSERT INTO signature VALUES (1, ?, '') ON CONFLICT(id) DO UPDATE SET day=excluded.day
        WHERE signature.day < excluded.day`).run(day).changes)
    },
    saveSignature(day, text, expected) {
      const conn = open()
      conn.exec('BEGIN IMMEDIATE')
      try {
        let changed
        if (expected !== undefined) {
          const prior = conn.prepare('SELECT day,text FROM signature WHERE id=1').get()
          if ((prior?.text || '') !== expected || (prior && prior.day > day)) {
            conn.exec('ROLLBACK')
            return false
          }
          changed = conn.prepare('INSERT OR REPLACE INTO signature(id,day,text) VALUES(1,?,?)').run(day,text).changes
        } else {
          // A manual edit archives today's text even if an earlier model call is still in flight.
          changed = conn.prepare('UPDATE signature SET text=? WHERE id=1 AND day=? AND NOT EXISTS (SELECT 1 FROM signature_history WHERE day=?)')
            .run(text,day,day).changes
        }
        if (changed) {
          conn.prepare('INSERT OR REPLACE INTO signature_history VALUES (?,?)').run(day, text)
          conn.exec('DELETE FROM signature_history WHERE day NOT IN (SELECT day FROM signature_history ORDER BY day DESC LIMIT 365)')
        }
        conn.exec('COMMIT')
        return Boolean(changed)
      } catch (err) { conn.exec('ROLLBACK'); throw err }
    },
    registerQQ(event, label) {
      const conn = open()
      conn.prepare('INSERT INTO qq_registrations VALUES (?,?,?,?,?) ON CONFLICT(appId,"group",member) DO UPDATE SET label=excluded.label,at=excluded.at WHERE excluded.at>qq_registrations.at')
        .run(event.appId, event.group, event.member, label, event.at)
      conn.exec('DELETE FROM qq_registrations WHERE rowid NOT IN (SELECT rowid FROM qq_registrations ORDER BY at DESC, rowid DESC LIMIT 500)')
    },
    qqRegistrations(scope) {
      const conn = open()
      conn.prepare('DELETE FROM qq_registrations WHERE at < ?').run(Date.now() - 86400000)
      if (scope) return conn.prepare('SELECT * FROM qq_registrations WHERE appId=? AND "group"=? ORDER BY at DESC').all(scope.appId, scope.group)
      return conn.prepare('SELECT * FROM qq_registrations ORDER BY at DESC').all()
    },
    groupFinds({ appId, group }) {
      return open().prepare('SELECT * FROM qq_reads WHERE appId=? AND "group"=? ORDER BY at DESC, rowid DESC LIMIT 2000').all(appId, group)
    },
    rememberGroup({ appId, group }, platform, item, at) {
      const conn = open()
      conn.prepare('INSERT OR REPLACE INTO qq_reads (appId,"group",platform,id,title,description,url,at,topic) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(appId, group, platform, item.id, item.title, item.description.slice(0, 500), item.url, at, item.topic || '')
      conn.prepare('DELETE FROM qq_reads WHERE appId=? AND "group"=? AND rowid NOT IN (SELECT rowid FROM qq_reads WHERE appId=? AND "group"=? ORDER BY at DESC, rowid DESC LIMIT 2000)')
        .run(appId, group, appId, group)
    },
    note(id, status) { open().prepare('UPDATE clock SET status=? WHERE id=?').run(status, id) },
    remember(platform, item, at, origin='') {
      const conn = open()
      conn.prepare(`INSERT INTO finds (platform,id,title,description,url,at,topic,origin) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(platform,id) DO UPDATE SET title=excluded.title,description=excluded.description,url=excluded.url,at=excluded.at,topic=excluded.topic,origin=excluded.origin
        WHERE excluded.at >= finds.at AND NOT
          (finds.origin='background' AND excluded.origin='chat')`).run(platform, item.id, item.title, item.description.slice(0, 500), item.url, at, item.topic || '',origin)
      conn.exec('DELETE FROM finds WHERE rowid NOT IN (SELECT rowid FROM finds ORDER BY at DESC, rowid DESC LIMIT 5000)')
    },
    context(event) {
      return open().prepare("SELECT incoming,outgoing,mentions FROM replies WHERE channel=? AND scope=? AND state='已发送' ORDER BY at DESC LIMIT ?").all(event.channel,event.scope,event.channel === 'qq' ? contextLimits.qq.turns : 3).reverse().map(({mentions,...row})=>({...row,mentions:JSON.parse(mentions)}))
    },
    finish(event, status, outgoing = '') { open().prepare('UPDATE replies SET state=?,outgoing=?,mentions=? WHERE channel=? AND id=?').run(status,outgoing,JSON.stringify(status==='已发送' ? event.mentions || [] : []),event.channel,event.id) },
    close() { db?.close(); db = undefined },
  }
}

export function activityRunner({ profile, store, browse, adapters, generate, refreshSignature, reviewInterests, wakeChat, life, request, now = Date.now }) {
  const actions=whaleActions(profile,now)
  let stopped = false
  let processing = 0
  const busy = new Set()
  function closeWhenIdle() { if (stopped && !busy.size && !processing) store.close() }
  function reply(event, adapter) {
    const start = enabledSince(profile.read(), event.channel)
    const time = now()
    if (stopped || !start || !actions.allowed('reply.'+event.channel) || !event.text?.trim() || !event.id || !event.scope ||
        !Number.isFinite(event.at) || event.at < Math.max(start, time - (pluginById.get(event.channel)?.channel?.maxAgeMinutes ?? 15) * minute) ||
        event.at > time + minute) return Promise.resolve()
    const channel=pluginById.get(event.channel)?.channel
    if (!channel) return Promise.resolve()
    if (channel.authorize) {
      event=channel.authorize(event,profile,store)
      if (!event) return Promise.resolve()
    }
    if (!store.reserve(event, time)) return Promise.resolve()
    return actions.run('reply.'+event.channel,()=>deliver(event, adapter, start))
  }
  async function deliver(event, adapter, start) {
    processing++
    let sending = false
    try {
      const settings = profile.read()
      const canSend = () => {
        const current = profile.read()
        return !stopped && actions.allowed('reply.'+event.channel) && enabledSince(current, event.channel) === start &&
          (pluginById.get(event.channel)?.channel?.stillAuthorized?.(event,profile) ?? true)
      }
      const text = adapter.respond
        ? await adapter.respond(event, store.context(event), canSend)
        : await generate(settings, event, store.context(event), store.publicContext(event))
      if (!canSend()) { store.finish(event, '已取消'); return }
      // Once delivery starts a timeout is ambiguous. A redelivery must never publish a second copy.
      store.finish(event, '发送中')
      sending = true
      await adapter.send(event, text, canSend)
      store.finish(event, '已发送', text)
    } catch (err) {
      store.finish(event, sending ? '发送待核实' : '失败')
      throw err
    } finally { processing--; closeWhenIdle() }
  }
  async function tracked(name, run) {
    if (stopped || busy.has(name)) return
    busy.add(name)
    try { await run() }
    finally { busy.delete(name); closeWhenIdle() }
  }
  function job(name, period, run) {
    return tracked(name, async () => {
      if (!store.due(name, period, now())) return
      try { store.note(name, await run()) }
      catch (err) { if (!stopped) store.note(name, err.publicMessage || '请求失败，请检查连接、账号和服务日志') }
    })
  }
  async function tick() {
    if (stopped) return
    const settings = profile.read()
    const tasks = []
    if (actions.presence().asleep) return
    for (const task of pluginJobs) {
      if (!actions.allowed(task.action)) continue
      tasks.push(actions.run(task.action,lease=>job(task.action,task.intervalMinutes*minute,async()=>{
        const check=()=>{if (stopped) throw Error('任务已停止');lease()}
        check()
        const readingTags=store.interests.forPlugin(task.owner,{profile,now,check,auto:true})
        const status=await task.run({options:pluginOptions(profile.read(),task.owner),at:now(),request,check,readingTags})
        check()
        return typeof status==='string' && status.trim() ? status.trim().slice(0,120) : '已完成'
      })))
    }
    for (const plugin of plugins) {
      if (!plugin.onTick || !actions.allowed(plugin.onTick.action)) continue
      const {action,run}=plugin.onTick
      tasks.push(tracked(plugin.id+'.tick',()=>actions.run(action,check=>{
        const active=()=>{if (stopped) return false; try {check();return true} catch {return false}}
        return run({life,wakeChat,roaming:roamSince(settings,plugin.id)},active)
      })))
    }
    if (refreshSignature) tasks.push(tracked('signature',()=>actions.run('signature',refreshSignature)))
    if (reviewInterests) tasks.push(tracked('interests',()=>reviewInterests(()=>!stopped)))
    for (const [id,feed] of Object.entries(feeds)) {
      const action='roam.'+id
      if (!actions.allowed(action) || feed.handlesRoaming?.({life})) continue
      // Keep persisted job IDs so upgrades do not repeat a completed slot.
      tasks.push(actions.run(action,lease=>job(feed.roamJob || action,30*minute,async()=>{
        const items=browse.forRoam?(await browse.forRoam(id)).items:rankItems(await browse(id),settings.platforms[id].interests)
        if (stopped || roamSince(profile.read(),id)!==roamSince(settings,id)) return '已暂停'
        lease()
        const prior=store.recentFinds(id,5000)
        const fresh=items.find(item=>!prior.some(row=>row.id===item.id))
        if (fresh) store.remember(id,fresh,now(),'background')
        return fresh?'记下新条目':'没有新条目'
      })))
    }
    for (const [channel, adapter] of Object.entries(adapters)) {
      if (!actions.allowed('reply.'+channel) || !adapter.poll) continue
      tasks.push(actions.run('reply.'+channel,()=>job(channel, 5 * minute, async () => {
        const events = await adapter.poll(Math.max(settings.activity[channel], now() - 15 * minute))
        for (const event of events) {
          if (stopped || profile.read().activity[channel] !== settings.activity[channel]) break
          await reply(event, adapter)
        }
        return '已检查通知'
      })))
    }
    await Promise.all(tasks)
  }
  if (refreshSignature) tracked('signature',()=>actions.run('signature',refreshSignature)).catch(() => {})
  const timer = setInterval(() => { tick().catch(() => {}) }, minute)
  timer.unref?.()
  return { tick, reply, stop() { stopped = true; clearInterval(timer); closeWhenIdle() } }
}
