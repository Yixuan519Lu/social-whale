import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import manifest from '../package.json' with { type: 'json' }
import { localDiagnostics, updateChecker } from '../lib/whale-diagnostics.mjs'
import { defaults } from '../lib/whale-profile.mjs'
import { plugins } from '../lib/whale-plugins.mjs'

function tempDir(t) {
  const dir = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'social-whale-check-'))
  t.after(() => dir.remove())
  return dir.path
}

test('fresh install reads package resources and every registered module without creating storage', t => {
  const home = tempDir(t)
  const report = localDiagnostics({ home, startedAt: 0 })
  const rows = report.groups.flatMap(g => g.rows)
  assert.equal(report.project.version, manifest.version)
  assert.equal(report.project.repository, 'https://github.com/Yixuan519Lu/social-whale')
  assert.equal(rows.filter(r => r.status === 'error').length, 0)
  assert.equal(rows.filter(r => r.status === 'idle').length, 2)
  for (const p of plugins) assert.ok(rows.some(r => r.label === p.name && r.detail.endsWith(p.defaultEnabled ? '已启用' : '已关闭')))
  assert.deepEqual(fs.readdirSync(home), [])
  assert.ok(!JSON.stringify(report).includes(home))
})

test('diagnostics detects incomplete installation, version drift and wrong package source', t => {
  const root = tempDir(t)
  const diagnose = () => localDiagnostics({ home: root, root, startedAt: 0 }).groups[0].rows
  assert.ok(diagnose().every(r => r.status === 'error'))
  const write = data => fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(data))
  write({ ...manifest, version: '0.1.0' })
  assert.match(diagnose()[0].detail, /0\.1\.0.*重启/)
  write({ ...manifest, repository: { url: 'https://github.com/other/project' } })
  assert.match(diagnose()[0].detail, /来源/)
})

test('a pnpm profile that switched packages reports the installed version even while the old copy exists', t => {
  const home = tempDir(t)
  const modules = path.join(home, 'node_modules')
  const loaded = path.join(modules, '.pnpm', 'previous', 'node_modules', manifest.name)
  const active = path.join(modules, manifest.name)
  const installedVersion = (Number(manifest.version.split('.')[0]) + 1) + '.0.0'
  for (const [dir, version] of [[loaded, manifest.version], [active, installedVersion]]) {
    fs.mkdirSync(dir, {recursive:true})
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({...manifest, version}))
  }
  const check = localDiagnostics({home, root:loaded, startedAt:0}).groups[0].rows[0]
  assert.equal(check.status, 'error')
  assert.ok(check.detail.includes('磁盘版本 ' + installedVersion))
})

test('SQLite probes distinguish unreadable data from unused stores and never return the contents', t => {
  const home = tempDir(t)
  const storage = () => localDiagnostics({home, startedAt:0}).groups[1].rows
  const file = path.join(home, 'whale-social.sqlite')
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE profile(id INTEGER PRIMARY KEY, data TEXT); INSERT INTO profile VALUES(1,'broken-private-value')")
  db.close()
  const activityFile = path.join(home, 'whale-activity.sqlite')
  fs.writeFileSync(activityFile, 'damaged')
  assert.deepEqual(storage().map(r => r.status), ['ok', 'error', 'error'])
  const conn = new DatabaseSync(file)
  const saved = defaults()
  saved.persona.name = 'private-test-value'
  saved.plugins.ledger = { enabled:false }
  conn.prepare('UPDATE profile SET data=?').run(JSON.stringify(saved))
  conn.close()
  const before = fs.readFileSync(file)
  const rows = storage()
  assert.equal(rows[1].status, 'ok')
  const report = localDiagnostics({home, startedAt:0})
  const ledger = report.groups[2].rows.find(r => r.label === plugins.find(p => p.id === 'ledger').name)
  assert.match(ledger.detail, /已关闭/)
  assert.doesNotMatch(JSON.stringify(report), /private-test-value/)
  assert.deepEqual(fs.readFileSync(file), before)
  fs.unlinkSync(activityFile)
  const activity = new DatabaseSync(activityFile)
  activity.exec('CREATE TABLE unrelated(id TEXT)')
  assert.match(storage()[2].detail, /缺少核心表/)
  activity.exec('CREATE TABLE clock(id TEXT PRIMARY KEY, at INTEGER, status TEXT)')
  activity.close()
  assert.equal(storage()[2].status, 'ok')
})

test('branch update compares numeric versions, accepts only this project and retries failures', async () => {
  let calls = 0
  const check = updateChecker(async (url, options) => {
    calls++
    assert.equal(url, 'https://raw.githubusercontent.com/Yixuan519Lu/social-whale/refs/heads/whale-social/package.json')
    assert.ok(options.signal instanceof AbortSignal)
    if (calls === 1) throw Error('offline')
    if (calls === 2) return Response.json({...manifest, repository:{url:'other'}})
    if (calls === 3) return Response.json({...manifest, version:'not-a-version'})
    return Response.json(manifest)
  })
  await assert.rejects(check(), /offline/)
  await assert.rejects(check(), /来源/)
  await assert.rejects(check(), /版本号/)
  const [a, b] = await Promise.all([check(), check()])
  assert.deepEqual(a, b)
  assert.equal(a.relation, 'same')
  await check()
  assert.equal(calls, 4)
  for (const [version, relation] of [['0.4.2','ahead'],['10.0.0','newer']]) {
    const result = await updateChecker(async () => Response.json({...manifest, version}))()
    assert.equal(result.relation, relation)
    assert.equal(result.hasUpdate, relation === 'newer')
  }
})
