import { createHash } from 'node:crypto'
import { requestJson, unavailable } from './social-messages.mjs'

export const bvPattern = /^BV[A-Za-z0-9]{10}$/
const host = 'https://api.bilibili.com'
const referer = 'https://www.bilibili.com/'
const safeId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,19}$/.test(String(value))
const mix = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13]
function signed(params, nav) {
  const key = url => new URL(url).pathname.split('/').pop().split('.')[0]
  const raw = key(nav.wbi_img.img_url) + key(nav.wbi_img.sub_url)
  const values = {...params, wts:String(Math.floor(Date.now()/1000))}
  const query = Object.keys(values).sort().map(name =>
    encodeURIComponent(name)+'='+encodeURIComponent(String(values[name]).replace(/[!'()*]/g,''))).join('&')
  const data = new URLSearchParams(query)
  data.set('w_rid', createHash('md5').update(query + mix.map(i => raw[i]).join('')).digest('hex'))
  return data
}
async function limited(request, url, headers, max) {
  const r = await request(url, { headers, redirect:'error', signal:AbortSignal.timeout(12000) })
  if (!r.ok || Number(r.headers.get('content-length')) > max) { await r.body?.cancel(); throw Error('媒体不可用') }
  const chunks = []
  let total = 0
  for await (const chunk of r.body) {
    total += chunk.length
    if (total > max) throw Error('素材超过本次读取预算')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
function cdn(raw) {
  const u = new URL(raw, referer)
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !['hdslb.com','bilibili.com','bilivideo.com'].some(h => u.hostname === h || u.hostname.endsWith('.'+h))) throw Error('素材地址不可用')
  return u.href
}
function sample(rows, n) {
  if (rows.length <= n) return rows
  return Array.from({length:n}, (_,i) => rows[Math.round(i*(rows.length-1)/(n-1))])
}
const clean = (v, n) => typeof v === 'string' ? v.trim().slice(0,n) : ''

export function biliVideoClient(secret, request = fetch) {
  async function headers() {
    const cookie = await secret('DSHW_BILI_SESSDATA')
    return { Referer: referer, ...(cookie && /^[!-~]+$/.test(cookie) && !/[;,]/.test(cookie) ? { Cookie:'SESSDATA=' + cookie } : {}) }
  }
  async function api(path, h) {
    const r = await requestJson(request,host+path,{headers:h})
    if (r.code !== 0 || !r.data) throw unavailable('B 站接口未提供数据（' + (Number(r.code) || '无数据') + '）')
    return r.data
  }
  async function gather(bvid, vision) {
    if (!bvPattern.test(bvid)) throw unavailable('请输入有效的 BV 号')
    const h = await headers()
    const meta = await api('/x/web-interface/view?bvid='+bvid,h)
    if (meta.bvid !== bvid || !safeId(meta.aid) || !safeId(meta.cid)) throw unavailable('B 站未返回这条视频')
    const {aid,cid} = meta
    const evidence = { bvid, aid:String(aid), title:clean(meta.title,200), author:clean(meta.owner?.name,100), description:clean(meta.desc,900),
      part:clean(meta.pages?.[0]?.part,100), topic:clean(meta.tname,80), subtitles:[], comments:[], hotspots:[], frames:[], missing:[] }
    const images = []
    async function attempt(label, run) {
      try { if (await run()) return } catch {}
      evidence.missing.push(label)
    }
    await attempt('字幕', async () => {
      const nav = await requestJson(request,host+'/x/web-interface/nav',{headers:h})
      const player = await api('/x/player/wbi/v2?'+signed({bvid,cid:String(cid)},nav.data),h)
      const tracks = player.subtitle?.subtitles || []
      const track = tracks.find(t=>t.lan==='zh-CN') || tracks.find(t=>t.lan?.includes('zh')) || tracks[0]
      if (!track?.subtitle_url) return
      const buf = await limited(request,cdn(track.subtitle_url),{Referer:referer},2_000_000)
      const lines = JSON.parse(buf).body.filter(r=>Number.isFinite(r.from) && r.from>=0 && typeof r.content==='string' && r.content.trim())
      evidence.subtitles = sample(lines,60).map(r=>({s:Math.floor(r.from),text:clean(r.content,95)}))
      return evidence.subtitles.length
    })
    await attempt('热评', async () => {
      const data = await api('/x/v2/reply?type=1&sort=2&pn=1&ps=6&oid='+aid,h)
      evidence.comments = (data.replies || []).slice(0,6).map(r=>clean(r.content?.message,140)).filter(Boolean)
      return evidence.comments.length
    })
    await attempt('弹幕热区', async () => {
      const xml = (await limited(request,'https://comment.bilibili.com/'+cid+'.xml',{Referer:referer},2_000_000)).toString()
      const bins = new Map()
      for (const m of xml.matchAll(/<d p="(\d+(?:\.\d+)?),[^"]*">([^<]*)<\/d>/g)) {
        const s = Math.floor(Number(m[1])/30)*30
        const bin = bins.get(s) || {s,count:0,example:clean(m[2],75)}
        bin.count++; bins.set(s,bin)
      }
      evidence.hotspots = [...bins.values()].sort((a,b)=>b.count-a.count).slice(0,4)
      return evidence.hotspots.length
    })
    if (vision) await attempt('画面快照',async () => {
      const shots = await api('/x/player/videoshot?index=1&bvid='+bvid+'&cid='+cid,h)
      const sheets = shots.image || []
      const cells = Number(shots.img_x_len)*Number(shots.img_y_len)
      if (!sheets.length || !Number.isSafeInteger(cells) || cells<1 || cells>400) return
      const times = Array.isArray(shots.index) ? shots.index.slice(shots.index[0]===0 && shots.index[1]===0 ? 1 : 0) : []
      for (const i of [...new Set([0,sheets.length-1])]) {
        const img = await limited(request,cdn(sheets[i]),{Referer:referer},2_000_000)
        if (img[0]!==0xff || img[1]!==0xd8) continue
        const period = times.slice(i*cells,(i+1)*cells)
        const seconds = period.map(t=>Number.isFinite(t) && t>=0 ? Math.floor(t) : null)
        evidence.frames.push({columns:shots.img_x_len,start:seconds[0] ?? null,end:seconds.at(-1) ?? null,seconds})
        images.push({type:'image_url',image_url:{url:'data:image/jpeg;base64,'+img.toString('base64')}})
      }
      return images.length
    })
    return {evidence,images}
  }
  async function share({ owner, channel, aid, bvid, title, reason, device, canSend, dispatch }) {
    if (!safeId(owner) || !safeId(aid) || !bvPattern.test(bvid) || !['dm','at'].includes(channel)) throw unavailable('分享目标无效')
    const h = await headers(), csrf = await secret('DSHW_BILI_CSRF')
    const session = h.Cookie
    if (!session || !/^[0-9a-f]{32}$/i.test(csrf)) throw unavailable('请绑定 B 站 SESSDATA 和 bili_jct')
    h.Cookie += '; bili_jct='+csrf
    const me = await api('/x/web-interface/nav',h)
    if (!me.isLogin || !safeId(me.mid)) throw unavailable('B 站账号需要重新登录')
    const text = '【AI鲸鱼】'+clean(reason,180).replace(/@/g,'＠')
    let url, body
    if (channel === 'at') {
      const person = await api('/x/space/wbi/acc/info?'+signed({mid:owner},me),h)
      if (String(person.mid)!==owner || !clean(person.name,80)) throw unavailable('无法核对主人昵称')
      const params = { type:'1', oid:aid, plat:'1', message:'@'+person.name+' '+text, csrf }
      body = new URLSearchParams(params)
      const proof = signed(params,me)
      url = host+'/x/v2/reply/add?'+new URLSearchParams({w_rid:proof.get('w_rid'),wts:proof.get('wts')})
      h.Referer = referer+'video/'+bvid+'/'
      h.Origin = 'https://www.bilibili.com'
    } else {
      if (String(me.mid)===owner) throw unavailable('私信的主人 UID 需要与鲸鱼登录账号不同')
      body = new URLSearchParams({ 'msg[sender_uid]':String(me.mid),'msg[receiver_id]':owner,'msg[receiver_type]':'1','msg[msg_type]':'1','msg[msg_status]':'0',
        'msg[timestamp]':String(Math.floor(Date.now()/1000)), 'msg[dev_id]':device, 'msg[content]':JSON.stringify({content:text+'\n'+title+'\nhttps://www.bilibili.com/video/'+bvid+'/'}), csrf })
      url = 'https://api.vc.bilibili.com/web_im/v1/web_im/send_msg'
    }
    if ((await headers()).Cookie !== session || await secret('DSHW_BILI_CSRF') !== csrf || !canSend() || !dispatch()) throw unavailable('分享配置已变更')
    const response = await request(url,{method:'POST',headers:h,body,signal:AbortSignal.timeout(15000),redirect:'error'})
    if (!response.ok) throw unavailable('未收到平台回执')
    const res = JSON.parse(await response.text(),(key,value,context)=>
      (key==='rpid' || key==='msg_key') && typeof value==='number' ? context.source : value)
    if (!Number.isInteger(res?.code)) throw unavailable('未收到平台回执')
    if (res.code !== 0) throw Object.assign(unavailable('B 站拒绝投递（'+res.code+'）'),{rejected:true})
    const receipt = channel==='dm' ? res.data?.msg_key : res.data?.rpid_str || res.data?.rpid
    if (!safeId(receipt)) throw unavailable('未收到平台回执')
    return String(receipt)
  }
  return {gather,share}
}
