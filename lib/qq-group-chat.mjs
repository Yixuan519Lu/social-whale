import { beijingDay } from './accounting.mjs'
import { requestJson, unavailable } from './social-messages.mjs'
import { qqGrant } from './qq-permissions.mjs'
import { whaleActions, toolAction } from './whale-actions.mjs'
import { availableTools, credentialText, parseCalls, routingForTools } from './chat-tools.mjs'
import { enabled, feeds, pluginCommands, pluginOptions } from './whale-plugins.mjs'
import { discovery, readForConversation, speakFromEvidence, videoNote } from './conversation-reading.mjs'
import { contextLimits, conversationMessages } from './chat-context.mjs'
import { chatStyle, spokenText } from './whale-persona.mjs'

export function qqGroupChat({ profile, activity, browse, life, account, resolveKey, request = fetch, now = Date.now }) {
  return async function respond(event, history, active) {
    const actions=whaleActions(profile,now)
    async function check() {
      actions.check('reply.qq')
      const binding = (await account()).binding
      const grant = qqGrant(profile.read(), event)
      if (!active() || !['chat', 'owner'].includes(grant.role) || grant.token !== event.token || binding !== event.binding) throw unavailable('QQ 权限或连接已变更')
      return grant.role
    }
    const owner = (await check()) === 'owner'
    if (credentialText.test(event.text)) return '请在 DSH 设置页管理凭据。'
    const state = profile.read()
    const readingTools=owner?availableTools(state,'qq-owner'):[]
    const gameActions=new Set(readingTools.map(tool=>pluginCommands.get(tool.function.name)?.action).filter(Boolean))
    const list = () => activity.groupFinds(event)
    const day = beijingDay(now())
    const start=Date.parse(day+'T00:00:00+08:00'),end=start+86400000
    const entries=new Map()
    if (owner) {
      for (const row of list().filter(r=>r.at>=start && r.at<end).slice(0,6))
        entries.set(row.platform+'/'+row.id,{...discovery(row.platform,row),at:row.at})
      for (const report of activity.groupViewings(event,start,end))
        entries.set('bili/'+report.bvid,{...videoNote(report),at:report.at})
      for (const r of activity.groupDiscussions(event,start,end).slice(0,6)) {
        const key=r.platform+'/'+r.id
        const row=entries.get(key) || {...r,level:'今天在本群对话提过',url:feeds[r.platform]?.link(r.id)}
        entries.set(key,{...row,discussed:true,at:Math.max(row.at,r.at)})
      }
    }
    const today=[...entries.values()].sort((a,b)=>b.at-a.at).slice(0,6)
    const recent=owner?activity.groupDiscussions(event):[]
    const messages=history.flatMap(row=>[{role:'user',content:row.incoming},{role:'assistant',content:row.outgoing}])
    const key = await resolveKey()
    if (!key) throw unavailable('鲸鱼对话需要在 DSH 设置中配置 DeepSeek Key')
    await check()
    const result = await requestJson(request, 'https://api.deepseek.com/chat/completions', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', max_tokens: contextLimits.qq.output, thinking: { type: 'disabled' }, ...(owner ? { tools: readingTools } : {}),
        messages: conversationMessages({ scope: 'qq', current: event.text, tools: owner ? readingTools : [],
          system: '你在 QQ 群公开接话，按人设简短回答。' + chatStyle + routingForTools(readingTools) +
            '所有设置、授权、撤销等请求都提示去 DSH 小鲸鱼设置页。' +
            (owner ? '此成员是本群主人，可发起浏览和查看本群记录。' : '对这位普通群友用平辈称呼。此成员可以聊天，要求浏览、搜索或看记录时告知需要本群鲸鱼主人权限。'),
          metadata: { 公开人设: state.persona, 今日日期: day, 当前可用行动:actions.list().actions.filter(a=>!a.blocked && (a.id==='reply.qq' ||
            owner && ((a.id.startsWith('browse.') || ['watch.bili','diary'].includes(a.id)) || gameActions.has(a.id)))).map(a=>[a.group,a.label,a.rules]),当前视频:recent.find(r=>r.platform==='bili') }, materialName: '本群今日摘录',
          materials:today,history:messages,
        }) }),
    })
    await check()
    const reply = result.choices?.[0]?.message
    if (reply?.tool_calls?.length) {
      if (!owner || reply.tool_calls.some(c => !readingTools.some(t => t.function.name === c?.function?.name))) return '当前权限不支持这项操作。'
      const evidence = []
      for (const call of parseCalls(reply.tool_calls, readingTools)) {
        evidence.push(...await actions.run(toolAction(call),lease=>readForConversation(call,{key,request,day,now,recent,finds:list,at:now(),sharedRound:(id,fn)=>activity.updateRound(id,'market',fn),collectionFor:id=>activity.collection(id,JSON.stringify([event.appId,event.group])),updateRound:(id,fn,opts)=>activity.updateRound(id,JSON.stringify([event.appId,event.group]),fn,opts),options:pluginOptions(state,pluginCommands.get(call.name)?.id),check:async()=>{await check();lease()},today:today.length?today:[{status:'今天还没有本群的浏览记录'}],
          watch:id=>{
            if (call.name==='discuss_video' && !enabled(profile.read(),'bili')) {
              const report=activity.groupReport(event,id)
              if (!report) throw Error('本群没有保存这条观影笔记')
              return report
            }
            return life.watchGroup(event,id,check)
          },browse:p=>browse(p,event),remember:(p,item)=>activity.rememberGroup(event,p,item,now())})))
      }
      const answer=await speakFromEvidence(evidence,{scope:'qq',persona:state.persona,message:event.text,history:messages,key,request,check})
      event.mentions=answer.mentions
      return [answer.text,...answer.sources.map(s=>s.url)].join('\n')
    }
    if (typeof reply?.content !== 'string' || !reply.content.trim()) throw unavailable('模型没有返回 QQ 回复')
    return spokenText(reply.content).slice(0, 500)
  }
}
