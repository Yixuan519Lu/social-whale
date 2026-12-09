import { searchTopic } from '../topic-search.mjs'
import { gameChart, gameChartTopic } from './game-chart.mjs'
import { discovery } from '../conversation-reading.mjs'
import { bvPattern } from '../bili-video.mjs'

export const biliUrl = id => 'https://www.bilibili.com/video/'+id+'/'

export function videoLevel(coverage = {}) {
  if (coverage['字幕'] || coverage['画面']) return '读过视频片段'
  if (coverage['热评'] || coverage['弹幕']) return '只读到观众讨论'
  return '只看到标题简介'
}

export function videoNote(report, topic = '') {
  return {platform:'bili',id:report.bvid,title:report.title,url:biliUrl(report.bvid),topic:topic || report.topic || '',
    level:videoLevel(report.coverage),summary:report.summary,coverage:report.coverage,
    marks:(report.marks || []).slice(0,4),missing:report.missing,
    subtitles:(report.transcript || []).filter((_,i,a)=>i%Math.ceil(a.length/8)===0).slice(0,8),comments:report.comments?.slice(0,2),danmaku:report.hotspots?.slice(0,2)}
}
export async function readVideo(call,{recent,finds,browse,remember,watch,key,request,day,check}) {
  const current = recent.find(item=>item.platform==='bili')
  const chart=call.name==='browse_game_chart' || (call.name==='choose_video' && !call.query && current?.topic===gameChartTopic)
  const choosing = chart || call.name==='choose_video' || (call.name==='browse_feed' && call.platform==='bili')
  let topic = call.query || (choosing && current?.topic) || ''
  let picked
  let provenance
  if (choosing) {
    const platform = 'bili'
    const excluded = new Set(recent.filter(r=>r.platform==='bili').map(r=>r.id))
    let items
    try {
      if (chart) {
        topic=gameChartTopic
        const result=await gameChart({request,key,check,day,exclude:excluded})
        items=result.items.slice(0,8)
        provenance={source:result.source,issue:result.issue}
      } else {
        const cached = topic ? finds(platform).filter(r=>r.platform===platform && r.topic===topic && !excluded.has(r.id) && bvPattern.test(r.id)) : []
        if (cached.length) { items=cached; picked=cached[0] }
        else if (topic) items=await searchTopic(platform,topic,{key,request,check,day,exclude:excluded})
        else items=await browse(platform)
      }
    } catch {
      await check()
      return [{status:'读取失败',platform,topic}]
    }
    await check()
    if (chart && !items.length) return [{status:provenance.issue || '游戏榜里能确认的条目已经聊过了',topic,platform,...provenance}]
    if (chart && call.mode==='list') {
      const shown=items.slice(0,3)
      for (const item of shown) remember(platform,{...item,topic})
      return shown.map(item=>({...discovery(platform,item,topic),...provenance}))
    }
    const eligible=items.filter(item=>bvPattern.test(item.id) && !excluded.has(item.id))
    if (!picked) for (const item of eligible.slice(0,8).reverse()) remember(platform,{...item,topic:topic || item.topic})
    picked=eligible[0]
    if (!picked) return [{status:'没有找到尚未聊过的合适条目',topic,platform}]
  } else if (call.name==='discuss_video') {
    if (!current) return [{status:'这段对话还没有确定是哪条视频，问对方片名或链接'}]
    picked=current; topic=current.topic
  } else {
    picked={id:call.bvid,url:biliUrl(call.bvid)}
    topic=current?.id===call.bvid ? current.topic : ''
  }
  try {
    const report=await watch(picked.id)
    await check()
    return [{...videoNote(report,topic),...provenance}]
  } catch {
    await check()
    return [{...discovery('bili',picked,topic),...provenance,url:biliUrl(picked.id),status:'这次没取到视频内容',title:picked.title || picked.id}]
  }
}
