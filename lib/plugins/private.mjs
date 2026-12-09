import { action } from '../plugin-actions.mjs'
const actionRules=[action('chat','和主人聊天或主动开场','日常')]

export default {
  schema: 1,
  id: "private",
  category: "chat",
  name: "DSH 私聊",
  description: "和鲸鱼聊天，醒后一起回留言。",
  defaultEnabled: true,
  entry: "chat",
  panels: ["private"],
  routes:['chat.json'],
  assets:[{name:'chat.js',file:'assets/whale-chat.js',type:'application/javascript; charset=utf-8'}],
  onTick:{action:'chat',run({wakeChat},active) { return wakeChat?.(active) }},
  runtime:()=>import('../runtime/private.mjs'),
  actionRules,
  actions: actionRules.map(a=>a.id),
  tools: [],
  access: ["DSH 私聊会话"],
  data: "会话、未读留言、引用保存在原 SQLite，按会话隔离。",
  acceptance: "关闭时停止开场、接收新留言和醒后回复；重开后保留历史。",
  test: "whale-chat-test.mjs",
}
