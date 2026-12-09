import { feedActions, replyAction } from '../plugin-actions.mjs'
const actionRules=[...feedActions('tieba','贴吧','每半小时逛贴吧'),replyAction('tieba','贴吧')]
const channel={label:'贴吧',create({secret,request}) {
  let ready
  const adapter=()=>ready ??= import('../tieba-messages.mjs').then(m=>m.tiebaAdapter(secret,request))
  return {poll:async(...args)=>(await adapter()).poll(...args),send:async(...args)=>(await adapter()).send(...args)}
}}

import { forums } from '../reading-interests.mjs'

const feed = {
  order:10,
  label: '贴吧', scope: '回帖', credential: 'DSHW_TIEBA_BDUSS', cookie: 'BDUSS',
  identityUrl: 'https://tieba.baidu.com/dc/common/tbs',
  identity: payload => Number(payload?.is_login) === 1 ? { uid: '', nickname: '' } : null,
  loggedOut: payload => [0,'0',false].includes(payload?.is_login),
  rows: payload => payload.data?.thread_list,
  item(row, payload) {
    const id = String(row.tid || row.id)
    if (!/^[1-9]\d*$/.test(id) || Number(row.is_top) === 1) return null
    return { id, title: row.title, description: Array.isArray(row.abstract) ? row.abstract.map(p => p.text || '').join(' ') : '',
      topic: String(payload.data?.forum?.name || ''), author: String(row.author?.name || ''), url: 'https://tieba.baidu.com/p/' + id }
  },
  excerpts:{manual:'manual',background:'background'}, roamJob:'roam',
  itemLabel:'帖子', topicSuffix:'吧', hosts:['tieba.baidu.com'],
  path:/^\/p\/([1-9]\d*)\/?$/, link:id=>'https://tieba.baidu.com/p/'+id,
  urls(prefs,sequence,explore) {
    const unfamiliar=forums.filter(name=>!prefs.preferred.includes(name))
    const pool=explore && unfamiliar.length?unfamiliar:forums
    const discover=pool[sequence % pool.length]
    const board=!explore && prefs.preferred.length?prefs.preferred[sequence % Math.min(3,prefs.preferred.length)]:discover
    const url=name=>'https://tieba.baidu.com/mg/f/getFrsData?pn=1&kw='+encodeURIComponent(name)
    return [url(board),url(discover===board?forums[(forums.indexOf(discover)+1)%forums.length]:discover)]
  },
}

export default {
  feed,
  schema: 1,
  id: "tieba",
  category: "game",
  name: "逛贴吧",
  description: "看吧友的讨论，留下感兴趣的帖子。",
  help: "点开帖子看简介，选「听听鲸鱼的看法」聊聊这条讨论。想看楼主和吧友的原话，点「打开帖子」。",
  defaultEnabled: true,
  entry: "feed",
  readingSources: ["manual","background"],
  taskHint:'清醒且开启自动浏览时，每 30 分钟挑一条帖子。',
  panels: ["account","browsing","tasks"],
  actionRules,
  actions: actionRules.map(a=>a.id),
  channel,
  tools: [],
  access: ["贴吧公开内容","已绑定账号的通知和回帖"],
  data: "帖子摘要与兴趣保存在原 SQLite，绑定凭据由 DSH 管理。",
  acceptance: "停用后停止浏览与回复；草稿关闭时暂停接话。实读摘录打标签，同一帖子只计一票，设置与浏览页显示同一偏好。",
  test: "social-test.mjs",
}
