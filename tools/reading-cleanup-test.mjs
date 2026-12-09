import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { readingCleanup } from '../lib/reading-cleanup.mjs'
import { profileStore } from '../lib/whale-profile.mjs'
import { activityStore } from '../lib/social-activity.mjs'
import { soulSections } from '../assets/persona-markdown.js'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-clean-'))
  const activity = activityStore(dir)
  t.after(() => { activity.close(); fs.rmSync(dir, {recursive:true, force:true}) })
  const clean = readingCleanup(dir)
  return { dir, profile:profileStore(dir), activity,
    preview: filters => clean({action:'previewReadCleanup', ...filters}),
    remove: (filters,selected) => clean({action:'deleteReadCleanup', ...filters, selected}),
  }
}
const start = Date.parse('2026-12-03T00:00:00+08:00')
const day = '2026-12-03'
const item = {id:'001', title:'开发样片', description:'简介', url:'https://www.bilibili.com/'}

test('preview is read-only and deletions respect sources, dates, pagination and stale selections', t => {
  const {profile,activity,preview,remove} = fixture(t)
  const filter = {scope:'background',platform:'bili',dayFrom:day,dayTo:day,keyword:'开发'}
  assert.deepEqual(preview(filter),{rows:[],hasMore:false})
  for (let i=0; i<52; i++) activity.remember('bili',{...item,id:String(i)},start+i)
  activity.remember('bili',item,start+86400000)
  activity.remember('tieba',item,start)
  activity.rememberGroup({appId:'42',group:'group1'},'bili',item,start)
  profile.recordRead('bili',item)
  const first = preview(filter)
  assert.equal(first.rows.length,50)
  assert.ok(first.hasMore)
  const pageTwo = {...filter,page:1}
  const older = preview(pageTwo).rows
  assert.equal(older.length,2)
  assert.equal(older.at(-1).at,start)
  assert.deepEqual(remove(pageTwo,[older[0].key]),{deleted:1})
  assert.equal(preview(pageTwo).rows.length,1)
  const newest = first.rows[0]
  activity.remember('bili',{...item,id:'51',title:'开发样片已更新'},start+52)
  assert.throws(()=>remove(filter,[newest.key,first.rows[1].key]),{status:409})
  assert.equal(preview(filter).rows.length,50)
  assert.throws(()=>remove(filter,[]),{status:400})
  assert.throws(()=>preview({...filter,dayTo:'2026-02-30'}),{status:400})
  assert.throws(()=>preview({...filter,scope:'profile'}),{status:400})
  assert.equal(preview({scope:'group'}).rows.length,1)
  assert.equal(preview({scope:'manual'}).rows.length,1)
  assert.equal(preview({...filter,platform:'tieba'}).rows.length,1)
  assert.equal(preview({...filter,dayFrom:'2026-12-04',dayTo:'2026-12-04'}).rows.length,1)
})

test('clearing a journal entry invalidates derived memory and queued delivery while preserving unrelated data and delivery limits', t => {
  const {profile,activity,preview,remove} = fixture(t)
  const life=activity.life
  function watch(id,topic,at) {
    const slot=day+'/'+at
    const token=life.claim(slot,at,at)
    const report={bvid:id,aid:'123',title:id,topic,insight:'看见了细节',memory:'来自两条证据',marks:[{kind:'字幕'}],score:5,share:'看看这里'}
    life.save(report,day,at,{slot,token,routine:{share:true,owner:'321',channel:'dm'},shareRevision:0})
    return report
  }
  watch('开发样片','工艺',start)
  watch('正式样片','工艺',start+1000)
  watch('花园','园艺',start+2000)
  activity.claimSignature(day)
  activity.saveSignature(day,'花开了。')
  profile.recordRead('bili',item)
  assert.equal(life.memories().length,1)
  const filter={scope:'video',keyword:'开发'}
  const {key}=preview(filter).rows[0]
  assert.deepEqual(remove(filter,[key]),{deleted:1})
  assert.equal(life.report('开发样片'),undefined)
  assert.equal(life.report('正式样片').memory,'')
  assert.equal(life.report('花园').memory,'来自两条证据')
  assert.equal(life.memories().length,0)
  assert.equal(life.nextShare(day).bvid,'正式样片')
  assert.deepEqual(life.book(day).shares.map(s=>s.bvid),['正式样片'])
  assert.equal(activity.signature().text,'花开了。')
  assert.equal(profile.recent().length,1)
  watch('开发样片','工艺',start+3000)
  assert.deepEqual(life.book(day).shares.map(s=>s.bvid),['正式样片'])
})

test('one Beijing day merges sources and deletes just the checked item across both databases', t => {
  const {dir,profile,activity,preview,remove} = fixture(t)
  assert.deepEqual(preview({day}),{rows:[],hasMore:false})
  const scope = {appId:'42',group:'group1'}
  activity.rememberGroup(scope,'bili',item,start)
  activity.rememberGroup({...scope,group:'other'},'bili',item,start-1)
  activity.remember('bili',item,start+1)
  activity.remember('tieba',item,start+2)
  activity.life.save({bvid:item.id,title:item.title},day,start+3)
  profile.recordRead('bili',item)
  const db = new DatabaseSync(path.join(dir,'whale-social.sqlite'))
  try { db.prepare('UPDATE reading SET at=?').run(start+4) } finally { db.close() }
  let rows = preview({day}).rows
  assert.equal(rows.length,2)
  activity.remember('bili',{...item,title:'刚更新'},start+5)
  assert.throws(()=>remove({day},rows.map(r=>r.key)),{status:409})
  assert.equal(profile.recent().length,1)
  rows = preview({day}).rows
  const activityDb = new DatabaseSync(path.join(dir,'whale-activity.sqlite'))
  try {
    activityDb.exec("CREATE TRIGGER fail_group_delete BEFORE DELETE ON qq_reads BEGIN SELECT RAISE(ABORT,'test failure'); END")
    assert.throws(()=>remove({day},[rows.find(r=>r.platform==='bili').key]),/test failure/)
    assert.equal(profile.recent().length,1)
    assert.equal(activity.recentFinds('bili').length,1)
    activityDb.exec('DROP TRIGGER fail_group_delete')
  } finally { activityDb.close() }
  assert.deepEqual(remove({day},[rows.find(r=>r.platform==='bili').key]),{deleted:1,removedVideo:true})
  assert.equal(profile.recent().length,0)
  assert.equal(activity.life.report(item.id),undefined)
  assert.equal(activity.groupFinds(scope).length,0)
  assert.equal(activity.groupFinds({...scope,group:'other'}).length,1)
  assert.deepEqual(preview({day}).rows.map(r=>r.platform),['tieba'])
})

test('Markdown sections respect fenced examples and preserve custom headings', () => {
  const doc = '# 鲸鱼\n\n## 称呼\n普通话\n~~~md\n## 这是示例\n~~~\n## 新习惯\n慢慢来'
  const parts = soulSections(doc)
  assert.deepEqual(parts.map(p=>p.title),['称呼','新习惯'])
  assert.match(doc.slice(parts[0].start,parts[0].end),/## 这是示例/)
  assert.equal(doc.slice(parts[1].start,parts[1].end).trim(),'慢慢来')
  assert.deepEqual(soulSections('没有章节的自定义正文'),[])
})
