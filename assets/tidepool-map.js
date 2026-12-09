import { button, el } from './social-ui.js'

import { mountSeaMap } from './sea-map.js'
import { sea, artUrl } from './sea-world.js'
const icons={
  journal:'M4 4h6l2 2 2-2h6v15h-6l-2 2-2-2H4z M12 6v15',
  bag:'M5 10a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z M9 7V5a3 3 0 0 1 6 0v2 M8 13h8v4H8z',
  shop:'M3 10l2-6h14l2 6 M3 10q2 5 5 0 2 5 4 0 3 5 5 0 2 5 4 0 M5 13v7h14v-7 M10 20v-5h4v5',
}
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const ns='http://www.w3.org/2000/svg'
function symbol(parent,tag,value) {
  const svg=document.createElementNS(ns,'svg')
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('viewBox',tag==='use'?'0 0 64 64':'0 0 24 24')
  const shape=document.createElementNS(ns,tag)
  shape.setAttribute(tag==='use'?'href':'d',value)
  svg.append(shape)
  parent.prepend(svg)
}
function block(parent,name) {
  const node=el(parent,'div')
  node.className=name
  return node
}

export function mountTidepool(panel,back,plugin,signal,request,gameError) {
  const dialog=panel.closest('dialog')
  dialog.classList.add('sw-tide-dialog')
  panel.classList.add('sw-tide')
  const header=dialog.querySelector('header')
  const heading=header.querySelector('h2'), help=header.querySelector('[role=tooltip]')
  const exit=back.onclick
  header.prepend(back)
  const wallet=block(header,'sw-tide-wallet')
  header.insertBefore(wallet,help.parentNode)
  const body=block(panel,'sw-tide-body')
  const reply=block(panel,'sw-tide-reply')
  reply.setAttribute('role','status')
  const dock=el(dialog,'nav')
  dock.className='sw-tide-dock'
  dock.setAttribute('aria-label','赶海快捷栏')
  const side=el(dialog,'aside')
  side.className='sw-tide-side'
  side.hidden=true
  const sideHeader=block(side,'sw-tide-heading')
  const sideTitle=el(sideHeader,'h3')
  sideTitle.id='sw-tide-side-title'
  side.setAttribute('aria-labelledby',sideTitle.id)
  side.id='sw-tide-info'
  const close=button(sideHeader,'×',()=>toggleSide())
  close.setAttribute('aria-label','收起副窗')
  const sideBody=block(side,'sw-tide-side-body')
  const tabs=new Map()
  for (const [id,label] of [['bag','背包'],['journal','手账']]) {
    const tab=button(dock,label,()=>toggleSide(id))
    symbol(tab,'path',icons[id])
    tab.setAttribute('aria-controls',side.id)
    tab.setAttribute('aria-expanded','false')
    tabs.set(id,tab)
  }
  const shop=button(dock,'',()=>{
    if (!inventory || busy) return
    if (page==='shop') {navigate('map');return}
    if (companion.asleep) return
    if (page!=='map') navigate('map')
    seaMap?.goToPlace('shop',true)
  })
  symbol(shop,'path',icons.shop)
  const travelLabel=el(shop,'span','去小铺')
  let page='map', sidePage, inventory, revision=0, timer, busy=false, readError
  let companion,receipt,seaMap,selectedShell,choosing=false
  const camera={}
  signal.addEventListener('abort',()=>{clearTimeout(timer);seaMap?.dispose()},{once:true})
  back.onclick=()=>page==='map'?exit():navigate('map')
  function dismissSide(event) {
    if (sidePage) {event.preventDefault();toggleSide()}
  }
  dialog.addEventListener('cancel',dismissSide)
  dialog.addEventListener('sw-backdrop-dismiss',dismissSide)

  function toggleSide(next) {
    const previous=sidePage
    sidePage=next===sidePage?undefined:next
    side.hidden=!sidePage
    for (const [id,tab] of tabs) tab.setAttribute('aria-expanded',String(id===sidePage))
    if (sidePage) {
      drawSide()
      sideBody.scrollTop=0
      close.focus({preventScroll:true})
    } else tabs.get(previous)?.focus({preventScroll:true})
  }
  function drawSide() {
    if (!sidePage) return
    sideTitle.textContent=sidePage==='bag'?'贝壳背包':'赶海手账'
    sideBody.replaceChildren()
    if (!inventory) {el(sideBody,'p',readError?'暂时没有读到存档。':'正在读取…');return}
    if (sidePage==='bag') drawBag()
    else drawJournal()
  }
  function navigate(next) {
    const place=sea.byId.get(page)
    if (next==='map' && place) {
      camera.x=place.x
      camera.y=place.y+24
      camera.overview=false
    }
    const moveFocus=!side.contains(document.activeElement)
    page=next
    choosing=false
    selectedShell=undefined
    panel.scrollTop=0
    draw()
    if (moveFocus) back.focus({preventScroll:true})
  }
  function target(parent,label,action,key,disabled=false) {
    const b=button(parent,label,action)
    b.dataset.focus=key
    b.disabled=disabled
    return b
  }
  const activities={shore:drawBeach,market:drawShop}
  function drawMap() {
    seaMap=mountSeaMap(body,{
      camera,pet:{...companion,position:inventory.position},disabled:busy,onArrive:saveArrival,
      onEnter:place=>{if (!busy && !companion.asleep && inventory.position.place===place.id) navigate(place.id)},
    })
  }
  async function saveArrival(target) {
    if (busy || signal.aborted) return
    busy=true
    revision++
    receipt=undefined
    let landed
    try {
      const data=await request({action:'pluginArrive',target:{x:target.x,y:target.y}})
      if (signal.aborted) return
      sync(data)
      const place=sea.byId.get(inventory.position.place)
      if (!companion.asleep && place && place.id===target.place && activities[place.activity]) landed=place.id
    } catch(error) {
      if (!signal.aborted) {
        receipt={page:'map',error}
        busy=false
        await load()
      }
    } finally {
      busy=false
      if (!signal.aborted && landed) navigate(landed)
      else draw()
    }
  }
  function sprite(parent,art,cls,alt='') {
    const img=el(parent,'img')
    img.src=artUrl(art)
    img.alt=alt
    img.className=cls
    return img
  }
  function drawBeach(place) {
    const scene=block(body,'sw-shore-hero')
    scene.dataset.coast=place.shore
    sprite(scene,place.art,'sw-island-closeup')
    sprite(scene,'whale-girl','sw-shore-player',companion.name)
    el(scene,'small','今日可捡 '+inventory.remaining+' / '+inventory.dailyLimit+' 枚')
    const spot=target(scene,'拾贝',()=>{
      choosing=!choosing
      draw()
      if (choosing) body.querySelector('[data-pick]')?.focus({preventScroll:true})
    },'tide-pool',busy || !inventory.remaining)
    spot.className='sw-shore-spot'
    spot.setAttribute('aria-expanded',String(choosing))
    if (!inventory.remaining) spot.textContent='今日已捡满'
    if (!choosing) return
    const tray=block(body,'sw-tide-choices')
    for (const pick of inventory.picks) {
      const b=target(tray,pick,()=>act(pick),'pick-'+pick,busy || !inventory.remaining || inventory.shore!==place.shore)
      b.dataset.pick=pick
      b.setAttribute('aria-label',pick==='随手捡'?pick:'捡'+pick+'贝壳')
    }
  }
  function drawBag() {
    const grid=block(sideBody,'sw-shell-grid')
    for (const item of inventory.items) {
      const tile=el(grid,'article')
      symbol(tile,'use',item.icon)
      el(tile,'strong',item.name)
      el(tile,'small','× '+item.quantity)
      if (page==='shop' && item.buying) el(tile,'small','今日收购')
      tile.dataset.empty=String(!item.quantity)
    }
  }
  function drawJournal() {
    const history=block(sideBody,'sw-game-history')
    const entries=inventory.journal
    if (!entries?.length) {el(history,'p','第一枚贝壳捡起来，就有故事可记了。');return}
    const list=el(history,'ol')
    for (const item of entries) {
      const row=el(list,'li')
      el(row,'strong',item.title)
      const time=el(row,'time',clock.format(item.at))
      time.dateTime=new Date(item.at).toISOString()
      el(row,'small',item.detail)
      if (item.story) el(row,'p',item.story)
    }
  }
  function drawShop() {
    const keeper=inventory.shopkeeper
    const counter=block(body,'sw-shopkeeper')
    const ask=target(counter,'',()=>act('找掌柜问价'),'ask',busy)
    ask.setAttribute('aria-label','找豆姐问价')
    const portrait=el(ask,'img')
    portrait.src=keeper.portrait
    portrait.alt=''
    el(ask,'span','问豆姐')
    const words=el(counter,'div')
    el(words,'strong','豆姐')
    el(words,'p',inventory.shopRemaining===0?'今天的篮子装满啦，明天再来找我吧。':inventory.greeting || '鲸鱼来啦！来瞧瞧今天的收购价？')
    sprite(counter,'whale-girl','sw-shop-player',companion.name)
    if (!inventory.marketDay) return
    const title=block(body,'sw-tide-heading')
    el(title,'h4','今日收购')
    el(title,'small','还能收 '+inventory.shopRemaining+' / '+inventory.dailyBuyLimit+' 枚')
    const list=block(body,'sw-tide-orders')
    const buying=inventory.items.filter(i=>i.buying)
    for (const item of buying) {
      const choice=target(list,'',()=>{
        selectedShell=item.name
        draw()
      },item.name)
      choice.setAttribute('aria-label','查看'+item.name+'报价')
      choice.setAttribute('aria-pressed',String(selectedShell===item.name))
      symbol(choice,'use',item.icon)
      el(choice,'strong',item.name)
      el(choice,'small',item.price+' 金币')
    }
    const item=buying.find(i=>i.name===selectedShell)
    if (!item) return
    const quote=block(body,'sw-tide-quote')
    const diff=item.price-item.quote.last
    el(quote,'p',item.quote.reason)
    el(quote,'small',(diff===0?'价格持平':diff>0?'涨 '+diff+' 金币':'降 '+Math.abs(diff)+' 金币')+' · 持有 '+item.quantity+' 枚')
    const sell=target(quote,'卖 1 枚 · '+item.price+' 金币',()=>act(item.sell,{price:item.price,revision:item.quote.revision ?? 0}),item.sell,busy || !item.quantity || !inventory.shopRemaining)
    sell.setAttribute('aria-label',item.sell+'，'+item.price+'金币')
  }
  function draw() {
    if (signal.aborted) return
    const focus=body.contains(document.activeElement)?document.activeElement.dataset.focus:null
    const place=sea.byId.get(page)
    dialog.dataset.scene=page
    heading.textContent=place?.label || plugin.name
    help.textContent=place ? (place.activity==='shore'?'点拾贝点，再选随手捡或一种颜色。两岸每天共可捡 '+inventory.dailyLimit+' 枚。':'点豆姐问今日行情，点贝壳查看报价和理由，确认后卖一枚。成交后会换价。') : plugin.help
    back.textContent=page==='map'?'‹ 返回':'‹ 地图'
    shop.disabled=busy || !inventory || (page!=='shop' && companion.asleep)
    travelLabel.textContent=page==='shop'?'回地图':'去小铺'
    wallet.textContent=inventory?'金币 '+inventory.coins+'　·　贝壳 '+inventory.total+' 枚':''
    seaMap?.dispose()
    seaMap=undefined
    body.replaceChildren()
    reply.replaceChildren()
    drawSide()
    if (!inventory) {
      if (!readError) reply.textContent='正在打开海岛…'
    } else if (page==='map') drawMap()
    else {
      const place=sea.byId.get(page)
      activities[place.activity](place)
    }
    if (readError) {
      gameError(reply,readError)
      target(reply,'重新读取',load,'retry')
    } else if (receipt?.page===page) {
      if (receipt.error) gameError(reply,receipt.error)
      else {
        reply.textContent=receipt.text
        if (receipt.notice) el(reply,'small',receipt.notice)
      }
    }
    if (focus) body.querySelector('[data-focus="'+CSS.escape(focus)+'"]:not(:disabled)')?.focus({preventScroll:true})
  }
  function sync(data) {
    inventory=data.inventory
    if (data.companion) companion=data.companion
    readError=undefined
    clearTimeout(timer)
    const day=86400000
    if (data.companion) companion.refreshAt=Date.now()+Math.max(0,companion.changesAt-companion.now)
    if (page!=='map' && (companion.asleep || inventory.position.place!==page)) page='map'
    const midnight=day-(Date.now()+8*3600000)%day
    timer=setTimeout(load,Math.max(0,Math.min(midnight,companion.refreshAt-Date.now()))+100)
  }
  async function load() {
    const ticket=++revision
    try {
      const data=await request({action:'pluginHistory'})
      if (!signal.aborted && ticket===revision && !busy) {
        sync(data)
        draw()
      }
    } catch(err) {
      if (!signal.aborted && ticket===revision) {readError=err;draw()}
    }
  }
  async function act(input,offer) {
    if (busy || !inventory) return
    const origin=page
    busy=true
    revision++
    readError=undefined
    let waiting='鲸鱼正在潮池里找贝壳…'
    if (input==='找掌柜问价') waiting='豆姐在翻价牌…'
    else if (offer) waiting='豆姐在数金币…'
    receipt={page:origin,text:waiting}
    draw()
    try {
      const result=await request({action:'playPlugin',mapPlace:origin,input,marketDay:inventory.marketDay,offer})
      if (signal.aborted) return
      receipt=input==='找掌柜问价'?undefined:{page:origin,text:result.text,notice:result.narrationNotice}
      sync(result)
    } catch(error) {
      if (signal.aborted) return
      receipt={page:origin,error}
      busy=false
      await load()
    } finally {
      busy=false
      draw()
    }
  }
  draw()
  load()
}

export default mountTidepool
