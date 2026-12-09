import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

test('bundled appearances join existing role libraries and retain pins and custom images', async t => {
  const home = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'whale-roles-'))
  const cleanup = []
  t.after(() => { try { cleanup.reverse().forEach(dispose => dispose()) } finally { home.remove() } })
  const originalHome = process.env.DSH_HOME
  process.env.DSH_HOME = home.path
  const { default: plugin } = await import('../lib/index.js')
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome

  const routes = new Map()
  const ctx = {
    inject(_services, run) { run(ctx) }, get() {}, on() {},
    effect(setup) { cleanup.push(setup()) }, credentials: { resolve: async () => null },
    webServer: { register(route) { routes.set(route.path, route.handler) }, tapIndex() {} },
  }
  const broken = path.join(home.path, 'whale-social.sqlite')
  fs.writeFileSync(broken, 'unreadable database')
  plugin.apply(ctx)
  t.after(() => cleanup.reverse().forEach(dispose => dispose()))
  async function call(route, body) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    Object.assign(req, { url: '/dsh-whale/' + route, method: body ? 'POST' : 'GET', headers: { host: 'localhost' } })
    const res = { writeHead(status) { this.status = status }, end(data) { this.data = data } }
    await routes.get(req.url.split('?')[0])(req, res)
    return res
  }
  const brokenReport = JSON.parse((await call('about.json')).data)
  assert.ok(brokenReport.groups.flatMap(group => group.rows).some(r => r.status === 'error' && r.detail.includes('whale-social.sqlite')))
  fs.unlinkSync(broken)
  const list = async () => JSON.parse((await call('roles.json')).data).roles
  const initial = await list()
  assert.deepEqual(initial.map(role => role.name), ['小鲸鱼', '挤出窗口', '鲸鱼娘大头照'])
  const dir = path.join(home.path, 'whale-roles')
  const uploaded = { id: 'role_existing', name: '我的桌宠', createdAt: 7, pinnedAt: 11 }
  const legacy = { version: 1, roles: [{ id: 'default', name: '小鲸鱼', pinnedAt: null }, uploaded] }
  fs.writeFileSync(path.join(dir, 'roles.json'), JSON.stringify(legacy))
  const customImage = fs.readFileSync(new URL('../assets/DSniang1.png', import.meta.url))
  fs.writeFileSync(path.join(dir, 'role_existing.png'), customImage)
  const roles = await list()
  assert.equal(roles.length, 4)
  assert.equal(roles[0].name, uploaded.name)
  assert.equal(roles[0].builtin, false)
  assert.equal(roles.find(role => role.id === 'default').pinned, false)
  assert.deepEqual((await call('role-image.png?id=role_existing')).data, customImage)
  for (const [id, file] of [['whale-window', 'window-whale.png'], ['whale-portrait', 'whale-portrait.png']]) {
    const role = roles.find(entry => entry.id === id)
    assert.equal(role.builtin, true)
    assert.deepEqual((await call(role.url.replace('/dsh-whale/', ''))).data, fs.readFileSync(new URL('../assets/roles/' + file, import.meta.url)))
    assert.equal((await call('role-delete.json', { id })).status, 400)
    assert.equal((await call('role-pin.json', { id, pinned: true })).status, 200)
    assert.equal((await list())[0].id, id)
  }
  assert.equal((await list()).length, 4)
  assert.deepEqual((await call('avatar.png')).data, fs.readFileSync(new URL('../icon.png', import.meta.url)))
  const toggleLedger=async enabled=>{
    const snapshot=JSON.parse((await call('social-settings.json?view=settings')).data)
    assert.equal((await call('social-settings.json',{action:'plugin',id:'ledger',enabled,revision:snapshot.profile.revision})).status,200)
  }
  await toggleLedger(false)
  for (const route of ['balance','last-turn','usage-records','balance-adjustments','api-models']) {
    assert.equal((await call(route+'.json')).status,403)
  }
  const diagnostic = await call('about.json')
  assert.equal(diagnostic.status, 200)
  assert.equal(JSON.parse(diagnostic.data).project.name, '社牛鲸鱼')
  assert.equal((await call('usage-settings.json')).status,200)
  assert.equal((await list()).length,4)
  await toggleLedger(true)
  assert.equal((await call('last-turn.json')).status,200)
})
