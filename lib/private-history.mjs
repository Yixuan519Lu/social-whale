import { createHash, randomUUID } from 'node:crypto'
import { ProfileError } from './whale-profile.mjs'
import { contextLimits } from './chat-context.mjs'
import { credentialText } from './chat-tools.mjs'

const quietPeriod = 4 * 3600000
const leaseTime = 15 * 60000
// Reserve space within the private model context for history, tools, persona and output.
export const wakeMessageLimit = 14400

export function initializeHistory(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS private_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL, request TEXT NOT NULL,
    at INTEGER NOT NULL, question TEXT, answer TEXT, contextual INTEGER DEFAULT 0,
    UNIQUE(thread, request));
    CREATE INDEX IF NOT EXISTS private_page ON private_turns(thread,id);`)
  const columns = db.prepare('PRAGMA table_info(private_turns)').all()
  if (!columns.some(column => column.name === 'kind')) {
    db.exec(`ALTER TABLE private_turns ADD COLUMN kind TEXT NOT NULL DEFAULT 'turn';
      ALTER TABLE private_turns ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
      DROP INDEX IF EXISTS private_pending;`)
  }
  if (!columns.some(column => column.name === 'seen_at')) db.exec('ALTER TABLE private_turns ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0')
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS private_pending ON private_turns(thread)
    WHERE answer IS NULL AND kind IN ('turn','wake');
    CREATE INDEX IF NOT EXISTS private_mail ON private_turns(thread,id) WHERE kind='mail' AND answer IS NULL;`)
  const migrateSources=!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='private_discussions'").get()
  db.exec(`CREATE TABLE IF NOT EXISTS private_discussions(turn_id INTEGER, thread TEXT, platform TEXT, id TEXT,
    title TEXT, topic TEXT, at INTEGER, ordinal INTEGER, PRIMARY KEY(turn_id,platform,id));
    CREATE INDEX IF NOT EXISTS private_discussion_thread ON private_discussions(thread,turn_id DESC,ordinal);
    CREATE TRIGGER IF NOT EXISTS private_discuss_insert AFTER INSERT ON private_turns WHEN NEW.answer IS NOT NULL BEGIN
      INSERT OR IGNORE INTO private_discussions SELECT NEW.id,NEW.thread,j.value->>'platform',j.value->>'id',
        j.value->>'title',j.value->>'topic',NEW.at,j.key FROM json_each(NEW.answer,'$.mentions') j; END;
    CREATE TRIGGER IF NOT EXISTS private_discuss_reply AFTER UPDATE OF answer ON private_turns WHEN NEW.answer IS NOT NULL BEGIN
      INSERT OR IGNORE INTO private_discussions SELECT NEW.id,NEW.thread,j.value->>'platform',j.value->>'id',
        j.value->>'title',j.value->>'topic',NEW.at,j.key FROM json_each(NEW.answer,'$.mentions') j; END;
    CREATE TRIGGER IF NOT EXISTS private_discuss_trim AFTER DELETE ON private_turns BEGIN
      DELETE FROM private_discussions WHERE turn_id=OLD.id; END;`)
  if (migrateSources) {
    // Older replies saved source links but no evidence of watching. Recover only the conversational reference.
    const sources=db.prepare(`SELECT t.id,t.thread,t.at,j.key AS ordinal,j.value->>'title' AS title,j.value->>'url' AS url
      FROM private_turns t,json_each(t.answer,'$.sources') j WHERE t.contextual=1`)
    const insert=db.prepare('INSERT OR IGNORE INTO private_discussions VALUES(?,?,?,?,?,?,?,?)')
    for (const row of sources.iterate()) {
      const bv=/^https:\/\/www\.bilibili\.com\/video\/(BV[A-Za-z0-9]{10})\/?$/.exec(row.url)
      const post=/^https:\/\/tieba\.baidu\.com\/p\/([1-9]\d*)\/?$/.exec(row.url)
      if (bv || post) insert.run(row.id,row.thread,bv?'bili':'tieba',(bv || post)[1],row.title || '', '',row.at,row.ordinal)
    }
  }
}

function discussed(db,thread) {
  return db.prepare(`WITH ranked AS (SELECT *,row_number() OVER(PARTITION BY platform,id ORDER BY turn_id DESC) AS n
    FROM private_discussions WHERE thread=?)
    SELECT platform,id,title,topic FROM ranked WHERE n=1 ORDER BY turn_id DESC,ordinal LIMIT 100`).all(thread)
}
export function threadDigest(value) {
  if (typeof value!=='string' || !/^[a-f0-9]{64}$/.test(value)) throw new ProfileError('会话标识无效')
  return createHash('sha256').update(value).digest('hex')
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try { const value = fn(); db.exec('COMMIT'); return value }
  catch (err) { db.exec('ROLLBACK'); throw err }
}
function historyFor(db, thread) {
  const rows = db.prepare('SELECT kind,question,answer FROM private_turns WHERE thread=? AND contextual=1 ORDER BY id DESC LIMIT ?')
    .all(thread, contextLimits.private.turns).reverse()
  return rows.flatMap(row => {
    const answer = JSON.parse(row.answer)
    const urls = (answer.sources || []).slice(0,6).map(source => source.url)
    const content = urls.length ? answer.text + '\n以上条目的来源：\n' + urls.join('\n') : answer.text
    return [{ role:'user', content:row.kind === 'topic' ? '（鲸鱼先开口）' : row.question }, { role:'assistant', content }]
  })
}
function trim(db, thread) {
  db.prepare(`DELETE FROM private_turns WHERE thread=? AND answer IS NOT NULL AND id <=
    (SELECT id FROM private_turns WHERE thread=? ORDER BY id DESC LIMIT 1 OFFSET 5000)`).run(thread,thread)
}
function expire(db, thread, time) {
  db.prepare("DELETE FROM private_turns WHERE thread=? AND kind IN ('turn','wake') AND answer IS NULL AND at<?").run(thread,time-leaseTime)
}
function mailState(db, thread) {
  return db.prepare("SELECT COUNT(*) AS count,MAX(retry_at) AS retryAt FROM private_turns WHERE thread=? AND kind='mail' AND answer IS NULL").get(thread)
}
function latest(db, thread) {
  return db.prepare('SELECT id,kind,at,seen_at FROM private_turns WHERE thread=? ORDER BY id DESC LIMIT 1').get(thread)
}
function dueOpening(last,time) {
  if (!last) return true
  if (last.kind==='wake' && !last.seen_at) return false
  return Math.max(last.at,last.seen_at) <= time-quietPeriod
}
function page(db, thread, before, now, presence) {
  if (!Number.isSafeInteger(before) || before < 1) throw new ProfileError('历史页码无效')
  const rows = db.prepare(`SELECT id,kind,at,question,answer FROM private_turns WHERE thread=? AND id<? AND kind!='wait'
    AND (answer IS NOT NULL OR kind='mail') ORDER BY id DESC LIMIT 31`).all(thread,before)
  const pending = !!db.prepare("SELECT 1 FROM private_turns WHERE thread=? AND kind IN ('turn','wake') AND answer IS NULL AND at>=?").get(thread,now-leaseTime)
  const last = latest(db, thread)
  const mail = mailState(db,thread)
  return { more:rows.length>30, pending, presence, queued:mail.count, retryAt:mail.retryAt || 0,
    waiting:!presence?.asleep && last?.kind==='wait',
    canOpen:!presence?.asleep && !pending && !mail.count && dueOpening(last,now),
    turns:rows.slice(0,30).reverse().map(row => ({...row,question:row.kind==='wake'?null:row.question,answer:JSON.parse(row.answer)})) }
}
async function opening(db, thread, now, options) {
  const time = now()
  const presence = options.presence()
  const id = transaction(db, () => {
    expire(db,thread,time)
    const last = latest(db,thread)
    if (presence.asleep || !dueOpening(last,time) || mailState(db,thread).count) return
    db.prepare("DELETE FROM private_turns WHERE thread=? AND kind='wait'").run(thread)
    return db.prepare("INSERT INTO private_turns(thread,request,at,kind) VALUES(?,?,?,'wait')").run(thread,randomUUID(),time).lastInsertRowid
  })
  if (id && (options.random || Math.random)() < 0.5) {
    let answer
    try { answer = await options.topic(historyFor(db,thread).slice(-4)) } catch { /* The waiting narration remains available offline. */ }
    if (answer?.text && !options.presence().asleep) {
      db.prepare(`UPDATE private_turns SET kind='topic',answer=?,contextual=1 WHERE id=? AND kind='wait'
        AND id=(SELECT MAX(id) FROM private_turns WHERE thread=?)`).run(JSON.stringify(answer),id,thread)
      trim(db,thread)
    }
  }
  return page(db,thread,Number.MAX_SAFE_INTEGER,now(),options.presence())
}

export async function privateTurn(db, body, turn, now = Date.now, options = {}) {
  const thread = threadDigest(body.thread)
  if (body.action==='share') {
    const answer=options.share(body.bvid)
    if (!answer) throw new ProfileError('找不到这条分享了。',404)
    transaction(db,()=>{
      if (db.prepare("SELECT 1 FROM private_turns WHERE thread=? AND kind IN ('turn','wake') AND answer IS NULL AND at>=?").get(thread,now()-leaseTime))
        throw new ProfileError('等鲸鱼回完这句话，再打开分享吧。',409)
      db.prepare("DELETE FROM private_turns WHERE thread=? AND kind='wait'").run(thread)
      const request='share:'+body.bvid
      const prior=db.prepare('SELECT 1 FROM private_turns WHERE thread=? AND request=?').get(thread,request)
      if (!prior || discussed(db,thread)[0]?.id!==body.bvid)
        db.prepare("INSERT INTO private_turns(thread,request,at,kind,answer,contextual) VALUES(?,?,?,'topic',?,1)").run(thread,prior?randomUUID():request,now(),JSON.stringify(answer))
      trim(db,thread)
    })
    return page(db,thread,Number.MAX_SAFE_INTEGER,now(),options.presence())
  }
  if (body.action === 'open') return opening(db,thread,now,options)
  if (body.action === 'history') {
    const time = now()
    const snapshot = page(db,thread,body.before ?? Number.MAX_SAFE_INTEGER,time,options.presence?.())
    const last = snapshot.turns.at(-1)
    if (!body.before && last?.kind==='wake') db.prepare('UPDATE private_turns SET seen_at=? WHERE id=? AND seen_at=0').run(time,last.id)
    return snapshot
  }
  if (typeof body.message !== 'string' || !body.message.trim() || body.message.length>1200 ||
      typeof body.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(body.requestId)) throw new ProfileError('消息或发送标识无效')
  const time = now(), presence = options.presence?.()
  const record = transaction(db, () => {
    expire(db,thread,time)
    const prior = db.prepare('SELECT kind,question,answer FROM private_turns WHERE thread=? AND request=?').get(thread,body.requestId)
    const queued = question => ({queued:true,question,presence})
    if (prior?.kind==='mail') return { replay:queued(prior.question) }
    if (prior?.answer) return { replay:JSON.parse(prior.answer) }
    if (prior) throw new ProfileError('这段对话正在回复，请稍后再发。',409)
    const mail = mailState(db,thread)
    db.prepare("DELETE FROM private_turns WHERE thread=? AND kind='wait'").run(thread)
    if (presence?.asleep || mail.count) {
      const question = credentialText.test(body.message) ? '账号与连接' : body.message.trim()
      db.prepare("INSERT INTO private_turns(thread,request,at,kind,question) VALUES(?,?,?,'mail',?)").run(thread,body.requestId,time,question)
      return { replay:queued(question) }
    }
    const row = db.prepare('INSERT OR IGNORE INTO private_turns(thread,request,at) VALUES(?,?,?)').run(thread,body.requestId,time)
    if (!row.changes) throw new ProfileError('这段对话正在回复，请稍后再发。',409)
    return {id:row.lastInsertRowid}
  })
  if (record.replay) return record.replay
  try {
    const answer = await turn({message:body.message,thread:body.thread,history:historyFor(db,thread)}, {recent:discussed(db,thread)})
    const question = answer.omitFromHistory ? '账号与连接' : answer.localOnly ? 'QQ 群权限' : body.message.trim()
    db.prepare('UPDATE private_turns SET at=?,question=?,answer=?,contextual=? WHERE id=?').run(now(),question,JSON.stringify(answer),
      Number(!answer.localOnly && !answer.omitFromHistory),record.id)
    trim(db,thread)
    return answer
  } catch (err) {
    if (options.presence?.().asleep) {
      const question=credentialText.test(body.message)?'账号与连接':body.message.trim()
      const saved=db.prepare("UPDATE private_turns SET kind='mail',question=? WHERE id=? AND answer IS NULL").run(question,record.id)
      if (saved.changes) return {queued:true,question,presence:options.presence()}
    }
    db.prepare('DELETE FROM private_turns WHERE id=? AND answer IS NULL').run(record.id)
    throw err
  }
}

// A wake reply is its own transcript row. Each original, independently deduplicated letter stays in order.
export async function wakeLetters(db, turn, now, awake) {
  if (!awake()) return
  const threads = db.prepare(`SELECT thread FROM private_turns WHERE kind='mail' AND answer IS NULL
    GROUP BY thread HAVING MAX(retry_at)<=? ORDER BY MIN(id) LIMIT 8`).all(now())
  for (const {thread} of threads) {
    if (!awake()) return
    const batch = transaction(db, () => {
      const time = now()
      expire(db,thread,time)
      const rows = []
      let size = 0
      for (const row of db.prepare("SELECT id,at,question,retry_at FROM private_turns WHERE thread=? AND kind='mail' AND answer IS NULL ORDER BY id").iterate(thread)) {
        if (row.retry_at>time) return
        if (size+row.question.length+1>wakeMessageLimit) break
        size += row.question.length+1
        rows.push(row)
      }
      if (!rows.length) return
      const lease = db.prepare("INSERT OR IGNORE INTO private_turns(thread,request,at,kind) VALUES(?,?,?,'wake')").run(thread,randomUUID(),time)
      if (lease.changes) return {id:lease.lastInsertRowid,rows}
    })
    if (!batch) continue
    const question = batch.rows.map(row=>row.question).join('\n')
    const last = batch.rows.at(-1).id
    try {
      const mail={count:batch.rows.length,first:batch.rows[0].at,last:batch.rows.at(-1).at,
        continued:!!db.prepare("SELECT 1 FROM private_turns WHERE thread=? AND id>? AND kind='wake' AND answer IS NOT NULL").get(thread,batch.rows[0].id)}
      const answer = await turn({message:question,history:historyFor(db,thread)}, {letters:true,mail,recent:discussed(db,thread)})
      transaction(db, () => {
        if (!awake()) { db.prepare('DELETE FROM private_turns WHERE id=?').run(batch.id); return }
        const contextual = !answer.omitFromHistory && !answer.localOnly
        const safeQuestion = answer.localOnly ? 'QQ 群权限' : '账号与连接'
        const saved = db.prepare("UPDATE private_turns SET at=?,question=?,answer=?,contextual=? WHERE id=? AND answer IS NULL")
          .run(now(),contextual?question:safeQuestion,JSON.stringify(answer),Number(contextual),batch.id)
        if (!saved.changes) return
        db.prepare("UPDATE private_turns SET answer='null',question=CASE WHEN ? THEN question ELSE ? END WHERE thread=? AND kind='mail' AND answer IS NULL AND id<=?")
          .run(Number(contextual),safeQuestion,thread,last)
        trim(db,thread)
      })
    } catch {
      transaction(db, () => {
        if (db.prepare("DELETE FROM private_turns WHERE id=? AND answer IS NULL").run(batch.id).changes) {
          db.prepare("UPDATE private_turns SET retry_at=? WHERE thread=? AND kind='mail' AND answer IS NULL AND id<=?").run(now()+15*60000,thread,last)
        }
      })
    }
  }
}
