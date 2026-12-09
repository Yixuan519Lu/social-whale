import { platforms } from './social-platforms.mjs'
import { videoLevel } from './conversation-reading.mjs'

export function dayReadings(profile, activity, day) {
  const start = Date.parse(day + 'T00:00:00+08:00')
  const end = start + 86400000
  const byId = new Map()
  const rows = [...activity.findsSince(start, end).map(r=>({...r,discovered:true,discoveredAt:r.at})), ...profile.recent(5000, undefined, start, end).map(r=>({...r,manual:true,manualAt:r.at}))]
  for (const row of rows) {
    if (row.at < start || row.at >= end || !Object.hasOwn(platforms, row.platform)) continue
    const key = row.platform + '/' + row.id
    const prior = byId.get(key)
    const latest = !prior || row.at >= prior.at ? row : prior
    byId.set(key, {...prior, ...row, title:latest.title, at:latest.at,
      description:row.description || prior?.description, url:row.url || prior?.url})
  }
  return [...byId.values()].sort((a,b) => b.at-a.at)
}

export function readingJournal(profile, activity, day, {page=0,focus,thread}={}) {
  const items = new Map(dayReadings(profile, activity, day).map(row => [row.platform+'/'+row.id,row]))
  const {entries, shares} = activity.life.journal(day)
  function addVideo(data, field) {
    const key = 'bili/'+data.bvid
    const row = items.get(key) || {platform:'bili', id:data.bvid, title:data.title, url:'https://www.bilibili.com/video/'+data.bvid+'/'}
    row[field] = data
    if (data.at > (row.at || 0)) row.title = data.title
    row.at = Math.max(row.at || 0, data.at)
    items.set(key,row)
  }
  for (const {bvid,at,title,summary,diary,reflection,marks,coverage,missing,origin} of entries) {
    addVideo({bvid,at,title,summary,diary,reflection,marks,coverage,missing,origin,level:videoLevel(coverage)},'video')
  }
  for (const share of shares) addVideo(share,'share')
  if (thread) {
    const start=Date.parse(day+'T00:00:00+08:00')
    for (const r of activity.discussions(thread,start,start+86400000)) {
      const key=r.platform+'/'+r.id
      const row=items.get(key) || {...r,url:platforms[r.platform]?.link(r.id)}
      items.set(key,{...row,at:Math.max(row.at,r.at),discussed:true,discussedAt:r.at})
    }
  }
  const sorted = [...items.values()].sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id))
  const size = 30
  const index = focus ? sorted.findIndex(row=>row.platform==='bili' && row.id===focus) : -1
  const lastPage = Math.max(0,Math.ceil(sorted.length/size)-1)
  const current = index>=0 ? Math.floor(index/size) : Math.min(page,lastPage)
  const counts={发现:sorted.filter(r=>r.discovered).length,读过视频片段:sorted.filter(r=>r.video?.level==='读过视频片段').length,
    只读到观众讨论:sorted.filter(r=>r.video?.level==='只读到观众讨论').length,本段私聊提过:sorted.filter(r=>r.discussed).length}
  return {day,total:sorted.length,counts,page:current,hasMore:current<lastPage,items:sorted.slice(current*size,(current+1)*size)}
}
