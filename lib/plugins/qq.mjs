import { replyAction,rule } from '../plugin-actions.mjs'
import { qqAdapter, listenQQ } from '../qq-messages.mjs'
import { qqGrant, qqRoles, validQQScope } from '../qq-permissions.mjs'
const actionRules=[replyAction('qq','QQ 群',rule('按群成员授权接话，只有群主人可要求浏览'))]
const channel={
  label:'QQ 群',accountTitle:'QQ 机器人',accountHelp:'在 QQ 开放平台配置群消息回调。',maxAgeMinutes:4,
  authorize(event,profile,store) {
    if (!validQQScope(event)) return
    const grant=qqGrant(profile.read(),event)
    if (!['chat','owner'].includes(grant.role) || event.at<grant.since) return
    store.registerQQ(event,event.nickname || '')
    return {...event,token:grant.token,scope:JSON.stringify([event.appId,event.group,event.member,grant.token])}
  },
  stillAuthorized:(event,profile)=>qqGrant(profile.read(),event)?.token===event.token,
  create(ctx) {
    const adapter=qqAdapter(ctx.secret,ctx.request)
    let turn
    adapter.respond=async(event,history,active)=>{
      turn ??= import('../qq-group-chat.mjs').then(({qqGroupChat})=>qqGroupChat({...ctx,account:adapter.account}))
      return '【AI鲸鱼】'+(await (await turn)(event,history,active)).slice(0,1600)
    }
    adapter.listen=({active,reply,report})=>{
      const port=Number(process.env.DSHW_QQ_WEBHOOK_PORT)
      if (!Number.isInteger(port) || port<1 || port>65535) {
        report('请设置 DSHW_QQ_WEBHOOK_PORT 并配置 QQ HTTPS 回调')
        return
      }
      report('本机回调端口 '+port)
      return listenQQ(port,{account:adapter.account,enabled:active,reply},report)
    }
    return adapter
  },
}

export default {
  schema: 1,
  id: "qq",
  category: "chat",
  name: "QQ 群聊",
  description: "在群里接话，主人可以邀请鲸鱼一起逛。",
  defaultEnabled: true,
  entry: "settings",
  taskHint:'收到群里的 @ 时按成员权限接话。',
  panels: ["account","permissions","tasks"],
  actionRules,
  actions: actionRules.map(a=>a.id),
  channel,
  operations:[{name:'qqAccessInfo',access:'archive',run({store,activity}) {
    const {revision,qqGrants}=store.read()
    return {revision,roles:qqRoles,defaultRole:'chat',registrations:activity.qqRegistrations(),
      grants:qqGrants.map(({appId,group,member,role})=>({appId,group,member,role}))}
  }}],
  credentials:[
    {key:'DSHW_QQ_APP_ID', label:'QQ 机器人 AppID', pattern:/^\d{1,32}$/},
    {key:'DSHW_QQ_APP_SECRET',label:'QQ 机器人 AppSecret',pattern:/^[!-~]{8,256}$/},
  ],
  tools: [],
  access: ["群回调","按群和成员授权接话"],
  data: "群消息及授权按机器人、群和成员隔离，凭据交给 DSH。",
  acceptance: "开放平台能完成地址验证。群消息签名通过后按成员权限接话，工具仅对已授权的群主人开放。",
  test: "qq-permissions-test.mjs",
}
