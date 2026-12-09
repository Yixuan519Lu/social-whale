import { button, el, mountMapLabels } from './social-ui.js'
import { sea, artUrl, dockFor, destinationAt, seaRoute } from './sea-world.js'

const port=sea.byId.get('shop')
const harborView=height=>({x:port.x,y:port.y+123,zoom:Math.min(1,Math.max(.62,height/475)),overview:false})
const step=4
let water
function ocean() {
  if (water) return water
  // Render in logical art pixels so the coast shelves and ripples keep their hard pixel edges.
  water=document.createElement('canvas')
  water.width=Math.ceil(sea.width/step)
  water.height=Math.ceil(sea.height/step)
  const g=water.getContext('2d')
  const land=sea.places
  let seed=1041
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  g.fillStyle='#55b9c5'
  g.fillRect(0,0,water.width,water.height)
  for (let y=0;y<water.height;y++) for (let x=0;x<water.width;x++) {
    const d=Math.min(...land.map(p=>Math.hypot((x*step-p.x)/p.width,(y*step-p.y)/p.width*1.3)))
    const edge=d+.06*Math.sin(x*.086+y*.13)+.045*Math.sin(x*.23-y*.12)
    const current=Math.sin(x*.04+y*.056)+.5*Math.cos(x*.092-y*.032)
    g.fillStyle=edge<.63?'#bbedd4':edge<.80?'#97dfce':edge<1.04?'#80d6ce':current>.8?'#6ccbd0':current<-.6?'#58bfc9':'#62c6cc'
    g.fillRect(x,y,1,1)
  }
  for (let i=0;i<water.width*water.height/110;i++) {
    const x=Math.floor(random()*water.width),y=Math.floor(random()*water.height)
    const size=1+Math.floor(random()*3)
    g.fillStyle=i%5===0?'#bcf2e5':'#95dfda'
    g.fillRect(x,y,size,1)
    if(i%3===0) g.fillRect(x+size,y-1,2,1)
  }
  // Shoals seen through the water mark the stretches of open sea.
  g.fillStyle='#449fae'
  for(let i=0;i<22;i++) {
    const x=Math.floor(random()*water.width),y=Math.floor(random()*water.height)
    for(let j=0;j<3;j++) {
      const dx=x+j*4,dy=y+(j%2)*3
      g.fillRect(dx,dy,2,1);g.fillRect(dx+2,dy-1,1,1)
    }
  }
  return water
}

export function mountSeaMap(parent,{camera,pet,onArrive,onEnter,disabled}) {
  const section=el(parent,'div')
  section.className='sw-sea'
  const compass=el(section,'details')
  compass.className='sw-sea-compass'
  const toggle=el(compass,'summary','⌖')
  toggle.setAttribute('aria-label','地图导航')
  const bar=el(compass,'div')
  bar.className='sw-sea-bar'
  const jump=el(bar,'select')
  jump.setAttribute('aria-label','定位地图地点')
  el(jump,'option','定位地点…').value=''
  for(const p of sea.places) el(jump,'option',p.label).value=p.id
  const frame=el(section,'div')
  frame.className='sw-sea-frame'
  const view=el(frame,'div')
  view.className='sw-coast-map'
  view.tabIndex=0
  view.setAttribute('role','region')
  view.dataset.mapName='潮汐群岛'
  view.dataset.mapBackground=''
  view.setAttribute('aria-label','潮汐群岛，方向键移动视野，Home 回到鲸鱼')
  const surface=el(view,'div')
  surface.className='sw-sea-surface'
  const canvas=el(surface,'canvas')
  const painted=ocean()
  canvas.width=painted.width
  canvas.height=painted.height
  canvas.getContext('2d').drawImage(painted,0,0)
  canvas.setAttribute('aria-hidden','true')
  const pins=new Map()
  for (const place of sea.places) {
    const pin=button(surface,'',()=>goToPlace(place.id))
    pin.className='sw-map-place'
    pin.dataset.place=pin.dataset.focus=place.id
    pin.disabled=disabled || pet.asleep
    pin.setAttribute('aria-label',place.label)
    const sprite=el(pin,'img')
    sprite.src=artUrl(place.art)
    sprite.alt=''
    pin.dataset.mapName=place.label
    pins.set(place.id,pin)
  }
  const actor=el(surface,'div')
  actor.className='sw-sea-player'
  const image=el(actor,'img')
  image.src=artUrl('whale-girl')
  image.alt=''
  actor.tabIndex=0
  actor.setAttribute('role','img')
  actor.setAttribute('aria-label',pet.name)
  actor.dataset.mapName=pet.name
  actor.dataset.mapPassive=''
  const labels=mountMapLabels(frame)
  const marker=el(surface,'i')
  marker.className='sw-sea-target'
  marker.hidden=true
  const landing=el(section,'div')
  landing.className='sw-sea-landing'
  landing.setAttribute('aria-live','polite')
  let point={...pet.position},animation=0,saving=false
  function locationInfo() {
    landing.replaceChildren()
    delete landing.dataset.place
    if (pet.asleep) {el(landing,'span',pet.name+'睡着啦，醒来再出发。');return}

  }
  function paintPlayer() {
    actor.style.left=point.x*zoom+'px'
    actor.style.top=point.y*zoom+'px'
    actor.style.width=Math.max(30,92*zoom)+'px'
  }
  function travel(to) {
    if (!to || disabled || saving || pet.asleep) return
    const route=seaRoute(point,to)
    if (!route.length) return
    cancelAnimationFrame(animation)
    const start={...point},now=performance.now()
    const stops=[start,...route]
    const lengths=route.map((p,i)=>Math.hypot(p.x-stops[i].x,p.y-stops[i].y))
    const total=lengths.reduce((sum,n)=>sum+n,0)
    const duration=matchMedia('(prefers-reduced-motion: reduce)').matches?0:Math.min(2000,total*2.3)
    actor.dataset.moving='true'
    delete point.place
    landing.replaceChildren()
    marker.hidden=false
    marker.style.left=(100*to.x/sea.width)+'%'
    marker.style.top=(100*to.y/sea.height)+'%'
    function advance(time) {
      let distance=total*(duration?Math.min(1,(time-now)/duration):1)
      for (const [i,len] of lengths.entries()) {
        if (distance>len) {distance-=len;continue}
        const a=stops[i],b=stops[i+1],t=len?distance/len:1
        point={x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t}
        break
      }
      paintPlayer()
      if (time<now+duration) {animation=requestAnimationFrame(advance);return}
      point={...to}
      paintPlayer()
      actor.dataset.moving='false'
      marker.hidden=true
      saving=true
      onArrive(to)
    }
    animation=requestAnimationFrame(advance)
  }
  function goToPlace(id,locate=false) {
    const p=sea.byId.get(id)
    if (!p || disabled || saving || pet.asleep) return
    compass.open=false
    if (point.place===id && p.activity!=='landmark') {onEnter(p);return}
    if(locate) position({x:(p.x+point.x)/2,y:(p.y+point.y)/2+30,zoom,overview:false})
    travel(dockFor(p))
  }
  canvas.onclick=e=>{
    const r=surface.getBoundingClientRect()
    travel(destinationAt((e.clientX-r.left)/zoom,(e.clientY-r.top)/zoom))
  }

  const controls=el(bar,'div')
  controls.className='sw-sea-tools'
  const overview=button(controls,'全图',()=>position({...camera,overview:true}))
  const home=button(controls,'回到鲸鱼',()=>position({...harborView(view.clientHeight),x:point.x,y:point.y-20}))
  const smaller=button(controls,'−',()=>scaleBy(1/1.35))
  const larger=button(controls,'＋',()=>scaleBy(1.35))
  smaller.setAttribute('aria-label','缩小地图')
  larger.setAttribute('aria-label','放大地图')
  let zoom=1,ready=false
  function measure() {return Math.min(view.clientWidth/sea.width,view.clientHeight/sea.height)}
  function readCamera() {
    if (!ready || !view.clientWidth) return
    camera.x=(view.scrollLeft+view.clientWidth/2-surface.offsetLeft)/zoom
    camera.y=(view.scrollTop+view.clientHeight/2-surface.offsetTop)/zoom
  }
  function position(where) {
    if (!view.clientWidth) return
    labels.hide()
    const {x,y,overview:fit}=where
    const min=measure()
    zoom=fit?min:Math.min(1.85,Math.max(min,where.zoom))
    camera.overview=Boolean(fit)
    camera.zoom=zoom
    surface.style.width=sea.width*zoom+'px'
    surface.style.height=sea.height*zoom+'px'
    surface.style.marginTop=Math.max(0,(view.clientHeight-sea.height*zoom)/2)+'px'
    for(const p of sea.places) {
      const pin=pins.get(p.id)
      pin.style.left=p.x*zoom+'px'
      pin.style.top=p.y*zoom+'px'
      pin.style.width=Math.max(44,p.width*zoom)+'px'
    }
    view.scrollLeft=(fit?sea.width/2:x)*zoom+surface.offsetLeft-view.clientWidth/2
    view.scrollTop=(fit?sea.height/2:y)*zoom+surface.offsetTop-view.clientHeight/2
    overview.setAttribute('aria-pressed',String(Boolean(fit)))
    smaller.disabled=zoom<=min+.005
    larger.disabled=zoom>=1.845
    ready=true
    paintPlayer()
    readCamera()
  }
  function scaleBy(ratio) {
    readCamera()
    position({...camera,zoom:zoom*ratio,overview:false})
  }
  jump.onchange=()=>{
    const p=sea.byId.get(jump.value)
    if (p) {
      compass.open=false
      position({x:p.x,y:p.y,zoom:1,overview:false})
      pins.get(p.id).focus({preventScroll:true})
    }
    jump.value=''
  }
  view.onscroll=readCamera
  view.onkeydown=e=>{
    const shifts={ArrowRight:[80,0],ArrowLeft:[-80,0],ArrowDown:[0,80],ArrowUp:[0,-80]}
    if(shifts[e.key]) {e.preventDefault();view.scrollBy(...shifts[e.key])}
    if(e.key==='Home') {e.preventDefault();home.click()}
    if(e.key==='Enter' && e.target===view) {e.preventDefault();readCamera();travel(destinationAt(camera.x,camera.y))}
  }
  let drag,swallow=false
  view.onpointerdown=e=>{
    if(e.button!==0 || e.pointerType==='touch') return
    swallow=false
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:view.scrollLeft,top:view.scrollTop}
  }
  view.onpointermove=e=>{
    if(!drag || e.pointerId!==drag.id || !(e.buttons&1)) return
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y
    if(!swallow && Math.hypot(dx,dy)<5) return
    swallow=true
    if(!view.hasPointerCapture(e.pointerId)) view.setPointerCapture(e.pointerId)
    view.scrollLeft=drag.left-dx
    view.scrollTop=drag.top-dy
  }
  view.onpointercancel=view.onpointerup=()=>{drag=undefined}
  view.ondragstart=e=>e.preventDefault()
  view.addEventListener('click',e=>{if(swallow && e.detail){e.stopPropagation();e.preventDefault()}swallow=false},true)
  function initialView() {
    if (Number.isFinite(camera.zoom)) return camera
    const nearby=sea.places.filter(p=>p.activity!=='landmark' && Math.hypot(p.x-point.x,p.y-point.y)<450)
    const xs=[point.x,...nearby.flatMap(p=>[p.x-p.width/2,p.x+p.width/2])]
    const ys=[point.y,...nearby.flatMap(p=>[p.y-p.width/2,dockFor(p).y])]
    const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys)
    return {x:(left+right)/2,y:(top+bottom)/2,zoom:Math.min(.85,view.clientWidth/(right-left+50),view.clientHeight/(bottom-top+60))}
  }
  const observer=new ResizeObserver(()=>position(ready?camera:initialView()))
  observer.observe(view)
  position(initialView())
  locationInfo()
  return {goToPlace,dispose(){cancelAnimationFrame(animation);readCamera();observer.disconnect();labels.dispose()}}
}
