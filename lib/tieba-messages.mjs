import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { credentialId, requestJson, unavailable } from './social-messages.mjs'
import { actionSignal } from './whale-actions.mjs'

function readInbox(payload) {
  return new Promise((resolve, reject) => {
    const file = fileURLToPath(new URL('./tieba-inbox.py', import.meta.url))
    const child = execFile(process.env.DSHW_TIEBA_PYTHON || 'python3', ['-X','utf8',file], {
      timeout: 50000, signal:actionSignal(), maxBuffer: 256 * 1024, windowsHide: true,
    }, (err, stdout) => {
      if (err) return reject(unavailable('贴吧通知读取失败，请核对 Python、aiotieba 和账号登录状态'))
      try { resolve(JSON.parse(stdout)) } catch { reject(unavailable('贴吧通知格式无效')) }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(payload))
  })
}

async function postCodec() {
  // Only the protobuf codec is used. The credentials and transport stay with this plugin.
  try {
    const pkg = createRequire(import.meta.url).resolve('dsh-tieba-dive/package.json')
    return await import(pathToFileURL(path.join(path.dirname(pkg),'lib','tieba.js')).href)
  } catch { throw unavailable('缺少贴吧回复编解码器，请安装插件的可选依赖') }
}

export function tiebaAdapter(secret, request = fetch, inbox = readInbox, codec = postCodec) {
  async function session() {
    const value = await secret('DSHW_TIEBA_BDUSS')
    if (!value || !/^[!-~]{1,4096}$/.test(value) || /[;,]/.test(value)) throw unavailable('请先绑定贴吧账号')
    return value
  }
  return {
    async poll(since) {
      const value = await session()
      const events = await inbox({ session:value, since })
      return events.map(e => ({ ...e, binding:credentialId(value) }))
    },
    async send(event, text, canSend = () => true) {
      const bduss = await session()
      if (credentialId(bduss) !== event.binding) throw unavailable('贴吧账号已更换')
      if (!['THREAD','POST','COMMENT'].includes(event.kind) || !/^[1-9]\d*$/.test(event.tid) ||
          !/^[1-9]\d*$/.test(event.fid) || (event.kind !== 'THREAD' && !/^[1-9]\d*$/.test(event.root))) throw unavailable('贴吧回复目标无法确认')
      const { encodeAddPost, encodeAddFloor, parseAddPostResponse } = await codec()
      const identity = await requestJson(request, 'https://tieba.baidu.com/dc/common/tbs', { headers:{ Cookie:'BDUSS=' + bduss } })
      if (Number(identity.is_login) !== 1 || !identity.tbs) throw unavailable('贴吧登录已失效')
      let content = text
      if (event.kind === 'COMMENT') {
        if (!event.nickname || !event.portrait || !/^[1-9]\d*$/.test(event.pid)) throw unavailable('楼中楼的接收者无法确认')
        content = '回复 #(reply, ' + event.portrait.replace(/[,()]/g,'') + ', ' + event.nickname.replace(/[,()]/g,'') + ') :' + text
      }
      const args = { tid:event.tid, fid:event.fid, kw:event.kw, tbs:identity.tbs, bduss, content,
        quoteId:event.root, subPostId:event.kind === 'COMMENT' ? event.pid : '', replyUid:event.uid }
      const buffer = event.kind === 'THREAD' ? encodeAddFloor(args) : encodeAddPost(args)
      const body = new FormData()
      body.append('data', new Blob([buffer]), 'file')
      if ((await session()) !== bduss || !canSend()) throw unavailable('贴吧自动回复已暂停或账号已更换')
      const response = await request('https://tiebac.baidu.com/c/c/post/add?cmd=309731&format=protobuf', {
        method:'POST', body, headers:{ x_bd_data_type:'protobuf' }, redirect:'error', signal:AbortSignal.timeout(20000),
      })
      if (!response.ok) throw unavailable('贴吧未确认回帖')
      const result = parseAddPostResponse(Buffer.from(await response.arrayBuffer()))
      if (result.errno || !/^[1-9]\d*$/.test(result.pid)) throw unavailable('贴吧未返回有效回复编号')
    },
  }
}
