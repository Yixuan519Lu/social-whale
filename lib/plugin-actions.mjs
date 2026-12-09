export const replyLimit24h = 20
export const rule = (label,test) => ({label,test})
export const action = (id,label,group,...rules) => ({id,label,group,rules})
export const roaming = id => rule('已开启本平台后台浏览',state=>Boolean(state.roaming?.[id] ?? state.activity.roam))
export function feedActions(id,label,roamLabel,...roamRules) {
  return [
    action('browse.'+id,'浏览或搜索',label),
    action('summary.'+id,'读摘要、聊看法',label),
    action('draft.'+id,'拟草稿、提炼风格',label,rule('允许本平台发言草稿',state=>state.platforms[id]?.drafts)),
    action('roam.'+id,roamLabel,label,roaming(id),...roamRules),
  ]
}
export function replyAction(id,label,audience=rule('允许本平台发言草稿',state=>state.platforms[id]?.drafts)) {
  return action('reply.'+id,'查看通知并接话',label,rule('已开启本平台接话',state=>Boolean(state.activity[id])),audience,
    rule('各渠道合计每 24 小时最多 '+replyLimit24h+' 条'))
}
