import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import manifest from '../package.json' with { type: 'json' }
import { categories, enabled, plugins } from './whale-plugins.mjs'
import { readStoredProfile } from './whale-profile.mjs'

const require = createRequire(import.meta.url)
const repositoryOf = pkg => String(pkg?.repository?.url || '').replace(/^git\+/, '').replace(/\.git$/, '')
const repository = repositoryOf(manifest)
const branch = 'whale-social'
const project = { name: '社牛鲸鱼', version: manifest.version, repository, branch, history: repository + '/commits/' + branch + '/' }
const packageRoot = path.resolve(import.meta.dirname, '..')
const row = (label, detail, status = 'ok') => ({ label, detail, status })

function installCheck(root) {
  try {
    // pnpm keeps the loaded copy under .pnpm even after switching the profile's direct dependency.
    const store = path.dirname(path.dirname(path.dirname(root)))
    const direct = path.basename(root) === manifest.name && path.basename(path.dirname(root)) === 'node_modules'
      && path.basename(store) === '.pnpm' && path.basename(path.dirname(store)) === 'node_modules'
      ? path.join(path.dirname(store), manifest.name) : root
    const disk = JSON.parse(fs.readFileSync(path.join(direct, 'package.json'), 'utf8'))
    if (disk.name !== manifest.name || repositoryOf(disk) !== repository)
      return row('安装清单', '来源与社牛鲸鱼仓库不符，请核对安装来源', 'error')
    if (disk.version !== manifest.version)
      return row('安装清单', '磁盘版本 ' + disk.version + '，运行版本 ' + manifest.version + '，请重启 DSH', 'error')
    return row('安装清单', '磁盘与运行版本一致 · v' + manifest.version)
  } catch { return row('安装清单', '无法读取安装目录中的 package.json', 'error') }
}

function resources(root, label, files) {
  const missing = files.filter(file => {
    try {
      const p = path.join(root, file)
      fs.accessSync(p, fs.constants.R_OK)
      return !fs.statSync(p).isFile()
    } catch { return true }
  })
  return missing.length ? row(label, '缺失或不可读 · ' + missing.join('、'), 'error') : row(label, '文件可读')
}

function database(home, label, file, table, Database, inspect) {
  const location = path.join(home, file)
  try {
    fs.statSync(location)
  } catch (err) {
    return err.code === 'ENOENT' ? row(label, file + ' · 待首次使用', 'idle') : row(label, file + ' · 无法访问', 'error')
  }
  if (!Database) return row(label, file + ' · 缺少 SQLite 支持，无法检查', 'error')
  let db
  try {
    db = new Database(location, { readOnly: true })
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)
    if (!exists) return row(label, file + ' · 缺少核心表 ' + table, 'error')
    inspect(db)
    return row(label, file + ' · 核心表可读')
  } catch {
    return row(label, file + ' · 读取失败，请检查数据库及文件权限', 'error')
  } finally { db?.close() }
}

export function localDiagnostics({ home, root = packageRoot, client, dshVersion, startedAt }) {
  let Database
  try { Database = require('node:sqlite').DatabaseSync } catch { /* reported below */ }
  const install = [
    installCheck(root),
    resources(root, '宿主与设置入口', [manifest.main, 'lib/settings-client.js', 'cordis.patch.yml']),
    resources(root, '挂件与设置界面', ['assets/whale-widget.js', 'assets/social-settings.js', 'assets/social-ui.js', 'assets/social-ui.css', 'icon.png']),
    resources(root, '初始人设', ['SOUL.md']),
  ]
  let savedPlugins = {}
  const profile = database(home, '人设、偏好与手动阅读', 'whale-social.sqlite', 'profile', Database, db => {
    savedPlugins = readStoredProfile(db).plugins
  })
  const activity = database(home, '活动、聊天与游戏记录', 'whale-activity.sqlite', 'clock', Database, db => {
    db.prepare('SELECT id, at, status FROM clock LIMIT 0').all()
  })
  const storage = [
    row('SQLite 引擎', Database ? '可用' : '当前 Node 未提供 node:sqlite', Database ? 'ok' : 'error'),
    profile, activity,
  ]
  const modules = plugins.map(p => {
    const state = profile.status === 'error' ? '启用状态未知' : enabled({plugins: savedPlugins}, p.id) ? '已启用' : '已关闭'
    return row(p.name, categories[p.category] + ' · ' + state, 'info')
  })
  const runtime = [
    row('客户端', ({ desktop: '桌面端', web: '网页端' })[client] || '宿主未提供', 'info'),
    row('DSH 版本', dshVersion && dshVersion !== 'unknown' ? dshVersion : '宿主未提供', 'info'),
    row('运行环境', process.platform + ' ' + process.arch + ' · Node ' + process.version, 'info'),
    row('本次启动', new Date(startedAt).toISOString(), 'info'),
  ]
  return { ok: true, project, groups: [
    { title: '安装自检', rows: install }, { title: '数据存储', rows: storage },
    { title: '已注册模块（' + plugins.length + '）', rows: modules }, { title: '运行环境', rows: runtime },
  ] }
}

// This branch publishes numeric major.minor.patch versions.
function versionParts(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw Error('版本号格式无法比较')
  return version.split('.').map(BigInt)
}

export function updateChecker(request = fetch) {
  let cached, expiresAt = 0, pending
  const url = 'https://raw.githubusercontent.com' + new URL(repository).pathname + '/refs/heads/' + branch + '/package.json'
  async function check() {
    const res = await request(url, { signal: AbortSignal.timeout(7000), redirect: 'error' })
    if (!res.ok) throw Error('GitHub HTTP ' + res.status)
    const remote = await res.json()
    if (remote?.name !== manifest.name || repositoryOf(remote) !== repository) throw Error('分支清单来源不符')
    const current = versionParts(manifest.version)
    const changes = versionParts(remote.version).map((part, i) => part - current[i])
    const diff = changes.find(value => value !== 0n) || 0n
    cached = { ok: true, current: manifest.version, latest: remote.version, hasUpdate: diff > 0n,
      relation: diff > 0n ? 'newer' : diff < 0n ? 'ahead' : 'same' }
    expiresAt = Date.now() + 600_000
    return cached
  }
  return () => {
    if (cached && Date.now() < expiresAt) return Promise.resolve(cached)
    pending ??= check().finally(() => { pending = undefined })
    return pending
  }
}
