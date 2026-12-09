// Recorded function-call replies for the existing integration scenarios; never shipped with the plugin.
export const callTool = (name, args = {}) => ({ tool_calls: [{ type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
export const completion = message => Response.json({ choices: [{ message }] })

export function fixtureReply(payload) {
  if (payload.messages[0].content.startsWith('你正在和对方聊天。')) {
    const rows=JSON.parse(payload.messages[1].content)['本次工具材料']
    const lines=rows.map(row=>{
      if (row.total!==undefined) return row.total?'今天的浏览记录有 '+row.total+' 条':'今天还没有浏览记录。'
      if (row.status==='没有相关条目') return '没有找到关于'+row.topic+'的讨论。'
      if (row.status==='读取失败') return row.topic+'的搜索暂时不可用。'
      return [row.title,row.summary || row.excerpt,row.status].filter(Boolean).join('，')
    })
    return {content:JSON.stringify({text:lines.join('。'),cited:rows.filter(r=>r.id).map(r=>r.index)})}
  }
  const text = payload.messages.at(-1).content
  const tools = payload.tools?.map(tool => tool.function.name) || []
  const inPrivate = tools.includes('change_setting')
  const settings = new Map([
    ['每天自动看 4 部 B 站视频', ['routine.dailyVideos',4]],
    ['开启后台浏览', ['roam', true]], ['帮我开启后台浏览', ['roam', true]], ['开启 QQ 群自动回复', ['qq.replies', true]],
    ['开启 B 站自动回复', ['bili.replies', true]], ['开启贴吧自动回复', ['tieba.replies', true]], ['暂停自动回复', ['pauseReplies', false]],
    ['把名字改成阿鲸', ['name', '阿鲸']], ['把名字改成小蓝', ['name', '小蓝']], ['把语气改成保留 B 站 的空格', ['voice', '保留 B 站 的空格']],
    ['把 B 站兴趣设为物理、科技', ['bili.interests', '物理、科技']], ['关闭 B 站草稿', ['bili.drafts', false]], ['清空 B 站兴趣关键词', ['bili.interests', '']],
  ])
  if (inPrivate && settings.has(text)) {
    const [field, value] = settings.get(text)
    return callTool('change_setting', { field, value })
  }
  if (inPrivate && text === '查看设置') return callTool('show_settings')
  if (['QQ群 42 group1 授权 member1 主人', 'QQ群 42 group1 授权 guest 主人'].includes(text)) return callTool('qq_permissions_page')
  if (['授权 guest 主人','撤销 leader','查看权限','暂停全部自动回复','把名字改成圆鲸'].includes(text)) return { content: '请到 DSH 小鲸鱼设置页修改。' }
  if (['刷 B 站','去逛贴吧'].includes(text)) return tools.includes('browse_feed')
    ? callTool('browse_feed', { platform: text === '刷 B 站' ? 'bili' : 'tieba' }) : { content: '浏览需要本群鲸鱼主人权限。' }
  if (['今天逛了什么','今天逛了什么？','你今天都看了些什么？'].includes(text)) return tools.includes('today_readings')
    ? callTool('today_readings') : { content: '查看记录需要本群鲸鱼主人权限。' }
  if (text === '再讲讲刚才那条' && payload.messages.some(m => m.role === 'assistant' && m.content.includes('纸飞机'))) return { content: '接着聊纸飞机' }
  return { content: '你好呀' }
}
