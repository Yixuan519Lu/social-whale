// World coordinates are logical pixels. Adding an outlying place extends the scrollable sea.
export const seaArt=['harbor','reef','sand','beacon','blue-whale','whale-girl']
export const seaActivities={
  shore:{label:'拾贝'},
  market:{label:'商店'},
  landmark:{label:'地标'},
}
export function defineSea(places,activities=seaActivities) {
  const byId=new Map()
  for (const place of places) {
    if (!/^[a-z][a-z0-9-]*$/.test(place.id) || byId.has(place.id) || !place.label ||
        !Object.hasOwn(activities,place.activity) || !seaArt.includes(place.art) ||
        ![place.x,place.y,place.width].every(Number.isFinite) || place.width<64 ||
        Math.min(place.x,place.y)<place.width/2 ||
        (place.activity==='shore' && !['东岸','西岸'].includes(place.shore))) throw Error('无效的海域地点 '+place.id)
    byId.set(place.id,place)
  }
  return {places,byId,width:Math.max(...places.map(p=>p.x+p.width/2+160)),height:Math.max(850,...places.map(p=>p.y+p.width/2+150))}
}
export const sea=defineSea([
  {id:'shop',label:'豆姐的小铺',activity:'market',art:'harbor',x:704,y:345,width:208},
  {id:'west',label:'西岸礁池',activity:'shore',shore:'西岸',art:'reef',x:403,y:411,width:144},
  {id:'east',label:'东岸沙滩',activity:'shore',shore:'东岸',art:'sand',x:989,y:455,width:144},
  {id:'beacon',label:'北岬灯塔',activity:'landmark',art:'beacon',x:1115,y:136,width:132},
])
export const artUrl=art=>'/dsh-whale/sea-art.webp?id='+encodeURIComponent(art)

export const launchPoint={x:664,y:534}
export const dockFor=p=>({x:p.x,y:Math.round(p.y+p.width*.64+12),place:p.id})
const reefs=sea.places.map(p=>({x:p.x,y:p.y,rx:p.width*.54,ry:p.width*.52}))
export function destinationAt(x,y) {
  if (![x,y].every(Number.isFinite) || x<0 || y<0 || x>sea.width || y>sea.height) return null
  for (const [i,p] of sea.places.entries()) {
    const reef=reefs[i],dock=dockFor(p)
    if (Math.hypot((x-p.x)/reef.rx,(y-p.y)/reef.ry)<=1.01 || Math.hypot(x-dock.x,y-dock.y)<=30) return dock
  }
  return {x:Math.round(x),y:Math.round(y)}
}
function clearPassage(a,b) {
  return reefs.every(r=>{
    const x=(a.x-r.x)/r.rx,y=(a.y-r.y)/r.ry,dx=(b.x-a.x)/r.rx,dy=(b.y-a.y)/r.ry
    const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy || 1)))
    return Math.hypot(x+t*dx,y+t*dy)>=1
  })
}
// Tangential waypoints around each island keep trips in water, including mid-trip course changes.
const waypoints=reefs.flatMap(r=>Array.from({length:10},(_,i)=>{
  const angle=i*Math.PI/5
  return {x:r.x+Math.cos(angle)*r.rx*1.09,y:r.y+Math.sin(angle)*r.ry*1.09}
}))
export function seaRoute(from,to) {
  if (clearPassage(from,to)) return [to]
  const nodes=[from,to,...waypoints],remaining=new Set(nodes)
  const costs=new Map([[from,0]]),previous=new Map()
  while(remaining.size) {
    let best,least=Infinity
    for (const n of remaining) if ((costs.get(n)??Infinity)<least) {best=n;least=costs.get(n)}
    if (!best) return []
    if (best===to) {
      const route=[]
      for(let n=to;n!==from;n=previous.get(n)) route.unshift(n)
      return route
    }
    remaining.delete(best)
    for(const n of remaining) {
      const distance=least+Math.hypot(n.x-best.x,n.y-best.y)
      if (distance<(costs.get(n)??Infinity) && clearPassage(best,n)) {costs.set(n,distance);previous.set(n,best)}
    }
  }
  return []
}
