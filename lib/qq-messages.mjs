import http from 'node:http'
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { credentialId, requestJson, unavailable } from './social-messages.mjs'

function signingKey(secret) {
  const raw = Buffer.from(secret)
  const seed = Buffer.alloc(32)
  for (let i = 0; i < seed.length; i++) seed[i] = raw[i % raw.length]
  return createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]), format:'der', type:'pkcs8' })
}

export function qqAdapter(secret, request = fetch) {
  let token
  async function account() {
    const appId = await secret('DSHW_QQ_APP_ID'), appSecret = await secret('DSHW_QQ_APP_SECRET')
    if (!/^\d+$/.test(appId) || !appSecret) throw unavailable('请在后台设置中配置 QQ AppID 和 AppSecret')
    return { appId, appSecret, binding:credentialId(appId + '/' + appSecret) }
  }
  return {
    account,
    async send(event, content, canSend = () => true) {
      const { appId,appSecret,binding } = await account()
      if (binding !== event.binding) throw unavailable('QQ 机器人账号已更换')
      if (!token || token.binding !== binding || token.until <= Date.now()) {
        const auth = await requestJson(request, 'https://api.bot.qq.com/app/getAppAccessToken', {
          method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ appId,clientSecret:appSecret }),
        })
        if (!auth.access_token) throw unavailable('QQ 机器人授权失败')
        token = { binding, value:auth.access_token, until:Date.now()+Math.max(0,Number(auth.expires_in)-60)*1000 }
      }
      const accessToken = token.value
      if ((await account()).binding !== binding || !canSend()) throw unavailable('QQ 自动回复已暂停或账号已更换')
      const result = await requestJson(request, 'https://api.bot.qq.com/v2/groups/' + encodeURIComponent(event.group) + '/messages', {
        method:'POST', headers:{ 'Content-Type':'application/json', Authorization:'QQBot ' + accessToken, 'X-Union-Appid':appId },
        body:JSON.stringify({ content, msg_type:0, msg_id:event.messageId, msg_seq:1 }),
      })
      if (!result.id) throw unavailable('QQ 未确认消息发送')
    },
  }
}

export async function qqCallback({ headers, raw, account, enabled, reply, now = Date.now }) {
  const { appId, appSecret, binding } = await account()
  const requestAppId = headers['x-bot-appid']
  if (requestAppId !== undefined && requestAppId !== appId) return [403]
  const key = signingKey(appSecret)
  const stamp = headers['x-signature-timestamp'], signature = headers['x-signature-ed25519']
  const fresh = s => (typeof s === 'string' || typeof s === 'number') &&
    /^\d{10}$/.test(String(s)) && Math.abs(now() - Number(s)*1000) < 5*60000
  const hasSignatureHeaders = stamp !== undefined || signature !== undefined
  if (hasSignatureHeaders) {
    if (typeof stamp !== 'string' || !fresh(stamp) || !/^[\da-f]{128}$/i.test(signature || '') ||
        !verify(null,Buffer.concat([Buffer.from(stamp),raw]),createPublicKey(key),Buffer.from(signature,'hex'))) return [403]
  } else if (requestAppId !== appId) return [403]

  let body
  try { body = JSON.parse(raw) } catch { return [400] }
  if (!body || typeof body !== 'object') return [400]
  if (body.op === 13) {
    const ts = body.d?.event_ts, plain = body.d?.plain_token
    if (!fresh(ts) || typeof plain !== 'string' || !plain.length || plain.length > 256) return [400]
    // 首次验证只签发随机令牌，限制输入以隔离挑战应答与事件签名。
    if (!hasSignatureHeaders && /[^A-Za-z0-9._~+/=-]/.test(plain)) return [400]
    return [200, { plain_token:plain, signature:sign(null,Buffer.from(String(ts) + plain),key).toString('hex') }]
  }
  if (!hasSignatureHeaders) return [403]
  if (body.op === 1) return [200,{op:11,d:body.d}]
  const d = body.d
  if (enabled() && body.op === 0 && body.t === 'GROUP_AT_MESSAGE_CREATE' && !d?.author?.bot &&
      [d?.id,d?.group_openid,d?.author?.member_openid].every(id => typeof id === 'string' && id.length > 0 && id.length <= 256) &&
      typeof d.content === 'string' && d.content.trim()) {
    reply({ channel:'qq', id:appId+'/'+d.id, scope:[appId,d.group_openid,d.author.member_openid].join('/'),
      appId, group:d.group_openid, member:d.author.member_openid, messageId:d.id,
      nickname: String(d.author.member_nickname || d.author.username || '').slice(0, 64),
      text:d.content.trim().slice(0,1200), at:Date.parse(d.timestamp), binding })
  }
  return [200,{op:12,d:0}]
}

export function listenQQ(port, options, report) {
  const server = http.createServer({ requestTimeout:10000, headersTimeout:10000 }, async (req,res) => {
    function end(code, data) { res.writeHead(code, { 'Content-Type':'application/json' }); res.end(JSON.stringify(data || {})) }
    if (req.url !== '/social-whale/qq' || req.method !== 'POST') return end(404)
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 65536) return end(413)
        chunks.push(chunk)
      }
      const [code, data] = await qqCallback({ ...options, headers:req.headers, raw:Buffer.concat(chunks) })
      end(code, data)
    } catch { end(503) }
  })
  server.on('error', () => report('QQ 回调监听失败，请检查端口是否已被占用'))
  server.listen(port,'127.0.0.1')
  server.unref()
  return () => { server.close(); server.closeAllConnections() }
}
