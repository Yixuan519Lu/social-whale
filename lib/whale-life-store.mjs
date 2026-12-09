import { randomUUID } from 'node:crypto'
import { storeVideoTags } from './reading-tags.mjs'

export function initLife(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS life_device(id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS life_round(id TEXT PRIMARY KEY, at INTEGER, tries INTEGER, token TEXT, status TEXT, wake INTEGER);
    CREATE TABLE IF NOT EXISTS life_watch(bvid TEXT PRIMARY KEY, day TEXT, at INTEGER, title TEXT, report TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS life_watch_day ON life_watch(day,at);
    CREATE TABLE IF NOT EXISTS life_memory(topic TEXT, bvid TEXT, thought TEXT, at INTEGER, PRIMARY KEY(topic,bvid));
    CREATE TABLE IF NOT EXISTS life_forgotten(topic TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS life_share(bvid TEXT PRIMARY KEY, day TEXT, at INTEGER, title TEXT, reason TEXT, aid TEXT, owner TEXT, channel TEXT, revision INTEGER, status TEXT, receipt TEXT DEFAULT '');
    CREATE INDEX IF NOT EXISTS life_share_day ON life_share(day,at);`)
  db.prepare('INSERT OR IGNORE INTO life_device VALUES(1,?)').run(randomUUID().toUpperCase())
}
export function lifeStore(open,dailyShareLimit) {
  function memories(limit=24) {
    return open().prepare(`WITH ranked AS (
      SELECT *,count(*) OVER(PARTITION BY topic) AS count,row_number() OVER(PARTITION BY topic ORDER BY at DESC,bvid) AS n
      FROM life_memory WHERE topic NOT IN (SELECT topic FROM life_forgotten))
      SELECT topic,thought,bvid,count FROM ranked WHERE n=1 AND count>=2 AND thought<>'' ORDER BY at DESC LIMIT ?`).all(limit)
  }
  function report(bvid) {
    const row = open().prepare('SELECT report FROM life_watch WHERE bvid=?').get(bvid)
    return row && JSON.parse(row.report)
  }
  function finish(id,token,message) {
    return !!open().prepare(`UPDATE life_round SET status=CASE WHEN ?='稍后再试' AND tries>=2 THEN '本时段读取失败' ELSE ? END
      WHERE id=? AND token=? AND status='看片中'`).run(message,message,id,token).changes
  }
  function watchedOn(day) {
    return open().prepare("SELECT count(*) AS n FROM life_round WHERE id GLOB ? AND status='已记入手账'").get(day+'/*').n
  }
  return {
    device:()=>open().prepare('SELECT value FROM life_device WHERE id=1').get().value,
    report, memories, finish, watchedOn,
    recentTopicExamples() {
      return open().prepare(`WITH ranked AS (
        SELECT topic,bvid,at,row_number() OVER(PARTITION BY topic ORDER BY at DESC,bvid) AS n FROM life_memory
        WHERE topic NOT IN (SELECT topic FROM life_forgotten))
        SELECT r.topic,w.title,w.report->>'insight' AS insight,w.report->>'$.marks[0].note' AS observation
        FROM (SELECT * FROM ranked WHERE n=1 ORDER BY at DESC,topic LIMIT 24) r JOIN life_watch w USING(bvid)
        ORDER BY r.at DESC,r.topic`).all()
    },
    forget(topic) { open().prepare('INSERT OR IGNORE INTO life_forgotten VALUES(?)').run(topic) },
    sources(topic) { return open().prepare('SELECT w.bvid,w.title FROM life_watch w JOIN life_memory m USING(bvid) WHERE m.topic=? ORDER BY m.at DESC LIMIT 3').all(topic) },
    latestShare() { return open().prepare("SELECT bvid,title,reason,at,day FROM life_share WHERE status<>'已清理' ORDER BY at DESC LIMIT 1").get() },
    shareById(id) { return open().prepare("SELECT bvid,title,reason,day FROM life_share WHERE bvid=? AND status<>'已清理'").get(id) },
    journal(day) {
      const db = open()
      return { day, entries:db.prepare('SELECT at,report FROM life_watch WHERE day=? ORDER BY at DESC').all(day).map(r=>{
        const { transcript, comments, hotspots, ...entry } = JSON.parse(r.report)
        return {...entry,at:r.at}
      }),
        shares:db.prepare("SELECT bvid,title,at,reason,channel,status,receipt, CASE WHEN owner='' THEN 'widget' ELSE channel END AS delivery FROM life_share WHERE day=? AND status<>'已清理' ORDER BY at DESC").all(day) }
    },
    rounds(day) { return open().prepare('SELECT id,at,status,wake FROM life_round WHERE id LIKE ? ORDER BY at').all(day+'/%') },
    recentRounds() { return open().prepare('SELECT at,status FROM life_round ORDER BY at DESC LIMIT 20').all() },
    book(day) {
      return {...this.journal(day), rounds:this.rounds(day), memories:memories().map(m=>({...m,sources:this.sources(m.topic)}))}
    },
    claim(id,now,wake) {
      const token=randomUUID()
      const r=open().prepare(`INSERT INTO life_round VALUES(?,?,1,?,'看片中',?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,tries=tries+1,token=excluded.token,status=excluded.status
        WHERE tries<2 AND ((status='看片中' AND at<?) OR (status='稍后再试' AND at<?))`).run(id,now,token,wake,now-300000,now-180000)
      return r.changes ? token : null
    },
    save(data, day, at, {slot,token,routine,shareRevision}={}) {
      const db=open()
      db.exec('BEGIN IMMEDIATE')
      try {
        if (slot && watchedOn(day)>=routine.dailyVideos) {
          finish(slot,token,'已到每日观影上限')
          db.exec('COMMIT')
          return
        }
        if (slot && !finish(slot,token,'已记入手账')) { db.exec('ROLLBACK'); return }
        const added=db.prepare('INSERT OR IGNORE INTO life_watch VALUES(?,?,?,?,?)').run(data.bvid,day,at,data.title,JSON.stringify(data)).changes
        if (added) storeVideoTags(db,data,at)
        if (slot && !added) db.prepare("UPDATE life_round SET status='这部已经看过' WHERE id=? AND token=?").run(slot,token)
        if (added && data.insight && data.topic && data.marks.length) {
          const prior=db.prepare("SELECT thought FROM life_memory WHERE topic=? AND thought<>'' ORDER BY at DESC LIMIT 1").get(data.topic)
          db.prepare('INSERT OR IGNORE INTO life_memory VALUES(?,?,?,?)').run(data.topic,data.bvid,data.memory || prior?.thought || '',at)
        }
        if (added && slot && routine.share && data.score>=4 && data.share && data.marks.some(m=>['字幕','画面'].includes(m.kind))) {
          db.prepare(`INSERT OR IGNORE INTO life_share(bvid,day,at,title,reason,aid,owner,channel,revision,status)
            SELECT ?,?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM life_share WHERE day=?)<?`).run(data.bvid,day,at,data.title,data.share,data.aid,
            routine.owner,routine.channel,shareRevision,routine.owner?'待投递':'已收入挂件',day,dailyShareLimit)
        }
        db.exec('COMMIT')
        return added
      } catch(e) { db.exec('ROLLBACK'); throw e }
    },
    nextShare(day) {
      const db=open()
      db.prepare("UPDATE life_share SET status='已过期' WHERE status='待投递' AND day<?").run(day)
      return db.prepare("SELECT * FROM life_share WHERE status='待投递' AND day=? ORDER BY at LIMIT 1").get(day)
    },
    transition(bvid,from,to,receipt='') {
      return !!open().prepare('UPDATE life_share SET status=?,receipt=? WHERE bvid=? AND status=?').run(to,receipt,bvid,from).changes
    },
  }
}
