import { requestJson } from '../social-messages.mjs'
import { platforms } from '../social-platforms.mjs'
import { searchTopic } from '../topic-search.mjs'

export const gameChartTopic='近期热门游戏视频'
// A chart is positive evidence of popularity. A scoped web hit only establishes discovery.
export async function gameChart({request,key,check,day,exclude}) {
  const cutoff=Date.parse(day+'T00:00:00+08:00')-7*86400000
  let issue='暂时没能读到 B 站游戏榜'
  try {
    const result=await requestJson(request,'https://api.bilibili.com/x/web-interface/ranking/v2?rid=4&type=all')
    await check()
    if (result.code===0 && Array.isArray(result.data?.list)) {
      const items=new Map()
      for (const row of result.data.list) {
        if (!row || typeof row.title!=='string' || !row.title.trim()) continue
        const item=platforms.bili.item(row)
        if (!item || items.has(item.id)) continue
        items.set(item.id,{...item,description:String(item.description || '').slice(0,500),published:Number.isFinite(row.pubdate)?row.pubdate*1000:null})
      }
      // The chart period describes popularity. Older uploads can still be trending this week.
      const end=Date.parse(day+'T00:00:00+08:00')+86400000
      const dates=String(result.data.note || '').slice(0,250).matchAll(/(20\d{2})[-年/](\d{1,2})[-月/](\d{1,2})/g)
      const periods=Array.from(dates,([,y,m,d])=>Date.parse(y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0')+'T00:00:00+08:00')).filter(Number.isFinite)
      const videos=[...items.values()].filter(item=>item.published===null || item.published<end)
      const newest=periods.length?Math.max(...periods):Math.max(...videos.map(v=>v.published ?? 0))
      if (videos.length && newest>=cutoff && newest<end) {
        return {items:videos.filter(item=>!exclude.has(item.id)),source:'B 站游戏分区排行榜'}
      }
      issue=items.size?'这份游戏榜的近期热度没能核实':'游戏榜没有返回可核对的视频'
    } else if (Number.isInteger(result.code)) console.warn('[whale-chat] B 站游戏榜返回 code='+result.code)
  } catch { await check() }
  await check()
  const date=new Date(cutoff+8*3600000).toISOString().slice(0,10)
  try {
    const found=await searchTopic('bili','游戏视频 实况或玩法',{request,key,check,day,exclude,after:date})
    return {items:found,source:'近期游戏视频网页检索，热度未经榜单确认',issue}
  } catch {
    await check()
    return {items:[],source:'',issue:issue+'，备用搜索这次也没能完成'}
  }
}
