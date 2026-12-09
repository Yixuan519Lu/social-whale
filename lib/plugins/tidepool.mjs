import { destinationAt, dockFor, launchPoint, sea, seaArt } from '../sea-world.mjs'
import { ProfileError } from '../profile-error.mjs'
import { dailyBuyLimit, displayBook, quoteMarket, recordPurchase, shopkeeper } from '../shell-market.mjs'
import { beijingDay } from '../accounting.mjs'
import { randomInt, randomUUID } from 'node:crypto'

// A shell's ID is its permanent album key. Names and descriptions may change.
const shores = {
  东岸: [
    {id:'east_fan', color:'蓝色', name:'潮纹扇贝', detail:'壳面有三道蓝纹，合起来像一朵小浪花'},
    {id:'east_rice', color:'白色', name:'米粒螺', detail:'白壳圆滚滚，壳尖却翘起一点'},
    {id:'east_peach', color:'粉色', name:'桃花蛤', detail:'两片淡粉色的壳，边沿像沾了一圈胭脂'},
    {id:'east_honey', color:'金色', name:'蜂蜜螺', detail:'小小的螺塔透着蜂蜜色，凹槽里还夹着细沙'},
  ],
  西岸: [
    {id:'west_moon', color:'蓝色', name:'月牙贝', detail:'银蓝色的壳缘缺了一角，正好像弯月'},
    {id:'west_cloud', color:'白色', name:'云帽螺', detail:'奶白色的尖顶歪向一边，底下拖着一点海藻'},
    {id:'west_rose', color:'粉色', name:'玫瑰扇贝', detail:'凸起的粉纹一道叠一道，摸起来像小折扇'},
    {id:'west_tiger', color:'金色', name:'虎斑贝', detail:'金褐色的斑点藏在湿沙里，冲一下水才看得清'},
  ],
}
const shells = Object.values(shores).flat()
const picks=['随手捡',...shores.东岸.map(s=>s.color)]
const choices=[...picks,'查看背包','最近拾贝','找掌柜问价','去东岸','去西岸',...shells.map(s=>'出售'+s.name)]
const prices={'蓝色':3,'白色':2,'粉色':4,'金色':6}
const catalog=shells.map(s=>({id:s.id,name:s.name,base:prices[s.color]}))
const dailyLimit=10
function pickedToday(state,day) {
  if (state?.daily) return state.daily.day===day ? state.daily.count : 0
  return state?.inventory ? (state.recent ?? []).filter(r=>beijingDay(r.at)===day).length : 0
}
function arrive(state,target) {
  const position=destinationAt(target?.x,target?.y)
  if (!position) throw new ProfileError('请选择海图内的位置')
  const next=state?.inventory?{...state}:{inventory:{},coins:0,recent:[]}
  next.position=position
  const shore=sea.byId.get(position.place)?.shore
  if (shore) next.shore=shore
  return next
}

// Older bags retain the three catches they already recorded.
function journal(state) {
  return state?.journal ?? (state?.inventory ? state.recent ?? [] : [])
}
function record(state,entry) {
  state.journal=[entry,...journal(state)].slice(0,30)
}
function saveNarration(state,scene,text) {
  const entry=state?.journal?.find(row=>row.id===scene.entryId)
  if (!entry || entry.story) return {}
  entry.story=text
  return {state}
}

function snapshot(state,options,savedBook,day) {
  const book=savedBook?.day===day ? displayBook(savedBook) : undefined
  const bag=state?.inventory ?? {}
  const items=shells.map(s=>{
    const buying=book?.buying.includes(s.id) ?? false
    const quote=buying ? book.quotes.find(q=>q.id===s.id) : undefined
    return {icon:'/dsh-whale/shells.svg#'+s.id,name:s.name,buying,price:quote?.price,quote,quantity:bag[s.id] || 0,sell:'出售'+s.name}
  })
  return {recent:state?.inventory?state.recent:[],inventory:{journal:journal(state),position:state?.position ?? launchPoint,items,shopkeeper,dailyBuyLimit,shopRemaining:dailyBuyLimit-(book?.purchased ?? 0),dailyLimit,remaining:Math.max(0,dailyLimit-pickedToday(state,day)),coins:state?.coins || 0,
    marketDay:book?.day,source:book?.source,greeting:book?.greeting,total:items.reduce((n,s)=>n+s.quantity,0),shore:state?.shore || options.shore,shores:Object.keys(shores),picks}}
}
const sceneMotifs = {
  东岸:['远处跃起的海豚', '水鸟留在沙上的脚印', '浪花碰到鲸尾', '泡沫绕过贝壳'],
  西岸:['横着钻进岩缝的小螃蟹', '礁池里晃动的倒影', '海草轻轻挠痒', '石洼里游过的小虾'],
}
const pickNarration = '拾贝材料是虚构小游戏中的一次亲历。用鲸鱼第一人称说一两句自然的短话，总共不超过 90 字，提到实际捡到的贝名。' +
  '围绕 scene.motif 自己想一个很小的海边插曲，有一个具体动作或声音即可，可以和拾贝写在同一句里。每次换一种说法。' +
  '海岸、贝种、潮况以材料为准。小插曲只作景物描写，不新增收获、金币、交易或奖励，不播报库存，不说“模拟”“系统”“游戏潮池”，不以豆姐的口吻说话。'
const tides = ['退潮，礁石脚下露出一片湿沙','低潮，小水洼之间露出窄窄的沙道','涨潮，浪花正在漫过第一排石头','高潮，碎贝沿着岸边排成一条弧线']
function tide(shore, at) {
  const halfHours=Math.floor(at / 1_800_000)
  return tides[(halfHours + (shore==='西岸'?2:0)) % tides.length]
}

function checkMapPlace(state,input,id) {
  const place=sea.byId.get(id)
  const needed=input==='找掌柜问价' || input.startsWith('出售')?'market':'shore'
  if (!place || place.activity!==needed || state?.position?.place!==id || (place.shore && state.shore!==place.shore)) {
    throw new ProfileError('鲸鱼的位置变了，回地图靠岸后再试。',409)
  }
}

async function play(ctx) {
  const {input,options,round,check,at}=ctx
  await check()
  if (ctx.mapPlace!==undefined) round(state=>{checkMapPlace(state,input,ctx.mapPlace);return {}})
  await quoteMarket(ctx,catalog)
  await check()
  return round((previous,market)=>{
    const book=displayBook(market?.book)
    const state=previous?.inventory?previous:{inventory:{},coins:0,recent:[]}
    if (book?.day!==ctx.day || (state.daily && state.daily.day>ctx.day) || (ctx.now && beijingDay(ctx.now())!==ctx.day)) throw Error('潮市已经换日，请重新出发。')
    const shore=state.shore || options.shore
    if (ctx.mapPlace!==undefined) checkMapPlace(state,input,ctx.mapPlace)
    let summary, scene, marketState
    if (input==='找掌柜问价') {
      summary=book.purchased>=dailyBuyLimit?'豆姐今天已经收满了，明天再来吧。':'我去问了'+shopkeeper.name+'。她今天还能收 '+(dailyBuyLimit-book.purchased)+' 枚。她说：“'+book.greeting+'” '+snapshot(state,options,book,ctx.day).inventory.items.filter(s=>s.buying).map(s=>s.name+' '+s.price+' 金币：'+s.quote.reason).join('；')
    } else if (input==='去东岸' || input==='去西岸') {
      state.shore=input.slice(1)
      state.position=dockFor(sea.places.find(p=>p.shore===state.shore))
      summary='到'+state.shore+'啦，看看潮池里有什么？'
    } else if (input==='查看背包') {
      const {items,total,coins,remaining}=snapshot(state,options,book,ctx.day).inventory
      summary='背包里有 '+total+' 枚贝壳，'+coins+' 枚金币。今天还能捡 '+remaining+' 枚。'+items.filter(s=>s.quantity).map(s=>s.name+' × '+s.quantity).join('、')
    } else if (input==='最近拾贝') {
      summary=state.recent.map(r=>r.title+'（'+r.detail+'）').join('、') || '还没有拾贝记录。'
    } else if (input.startsWith('出售')) {
      const shell=shells.find(s=>s.name===input.slice(2))
      if (!shell) throw Error('没有这种贝壳')
      const quote=book.quotes.find(q=>q.id===shell.id)
      const price=quote.price
      if (ctx.expectedDay!==undefined && ctx.expectedDay!==book.day) summary='掌柜换了今日价牌，看看新报价再决定卖不卖。'
      else if (!book.buying.includes(shell.id)) summary='豆姐今天不收'+shell.name+'，先留在背包里吧。'
      else if (book.purchased>=dailyBuyLimit) summary='豆姐今天已经收满 '+dailyBuyLimit+' 枚了，贝壳先收好，明天再来。'
      else if (ctx.expectedDay!==undefined && (ctx.offer?.price!==price || ctx.offer?.revision!==(quote.revision ?? 0))) summary='豆姐刚换了报价，这枚还在背包里。看看面板上的新价，再决定卖不卖吧。'
      else if (!state.inventory[shell.id]) summary='背包里没有'+shell.name+'可以出售。'
      else {
        state.inventory[shell.id]--
        state.coins+=price
        record(state,{at,title:'卖出'+shell.name,detail:'豆姐的小铺 · 1 枚 · 收入 '+price+' 金币'})
        recordPurchase(book,quote)
        marketState={...market,book}
        summary='卖出一枚'+shell.name+'，'+shopkeeper.name+'递给我 '+price+' 枚金币。'+(book.purchased>=dailyBuyLimit?'小铺今天刚好收满啦。':'下一枚'+shell.name+'的收购价是 '+quote.price+' 枚金币。')
      }
    } else if (pickedToday(state,ctx.day)>=dailyLimit) {
      summary='今天已经捡满 '+dailyLimit+' 枚啦。等北京时间零点过后，再来海边走走吧。'
    } else {
      const pool=shores[shore]
      const shell=input==='随手捡'?pool[randomInt(pool.length)]:pool.find(s=>s.color===input)
      if (!shell) throw Error('请选择想找的贝壳颜色')
      const quantity=(state.inventory[shell.id] || 0)+1
      state.daily={day:ctx.day,count:pickedToday(state,ctx.day)+1}
      state.inventory[shell.id]=quantity
      summary='我在'+shore+'捡到了一枚'+shell.name+'，已经装进背包啦。'
      const motifs=sceneMotifs[shore]
      scene={entryId:randomUUID(),subject:shell.name,shore,detail:shell.detail,tide:tide(shore,at),motif:motifs[randomInt(motifs.length)]}
      const entry={at,title:shell.name,detail:shore+' · '+shell.color+' · 拾到 1 枚'}
      record(state,{...entry,id:scene.entryId})
      state.recent=[entry,...state.recent].slice(0,3)
    }
    return {state,marketState,result:{summary,scene,...snapshot(state,options,book,ctx.day)}}
  },{withMarket:true})
}

export default {
  schema:1, id:'tidepool', category:'game', name:'赶海拾贝', description:'陪鲸鱼拾贝，去豆姐的小铺换金币。',
  help:'点地图上的东岸、西岸或小铺，鲸鱼抵达后进入场景。点海面可自由移动，途中可改道。罗盘可查看全图。海岸上点拾贝再选颜色，两岸每天共可捡 '+dailyLimit+' 枚。点豆姐问价，点贝壳看理由，确认售价后卖一枚。成交后换价，全店每天收 '+dailyBuyLimit+' 枚，北京时间零点恢复额度。背包和手账可随时打开，收起就能接着玩。',
  defaultEnabled:false, entry:'command', renderer:'tidepool-map.js',
  assets:[
    {name:'tidepool-map.js',file:'assets/tidepool-map.js',type:'application/javascript; charset=utf-8'},
    {name:'sea-map.js',file:'assets/sea-map.js',type:'application/javascript; charset=utf-8'},
    {name:'sea-world.js',file:'lib/sea-world.mjs',type:'application/javascript; charset=utf-8'},
    {name:'tidepool-island.webp',file:'assets/tidepool-island.webp',type:'image/webp'},
    {name:'doujie.webp',file:'assets/doujie.webp',type:'image/webp'},
    {name:'shells.svg',file:'assets/shells.svg',type:'image/svg+xml'},
    {name:'sea-art.webp',type:'image/webp',file:params=>{
      const id=params.get('id')
      return seaArt.includes(id)?'assets/sea/'+id+'.webp':undefined
    }},
  ], panels:[], actions:[], tools:[],
  access:['本地模拟潮池','当前个人或 QQ 群的背包与金币','每日掌柜报价和每次拾贝旁白的 DeepSeek 调用'],
  data:'SQLite 保存每日拾贝计数、各品种库存、金币、所在海岸、最近三次拾贝、最近 30 笔拾贝与交易手账、共用价牌和鲸鱼最后抵达的位置。',
  acceptance:'紧凑主窗在抵达后切换到两岸或小铺，返回定位到原岸。背包和手账独立开合，途中查看能继续抵达，收起保留选择、报价和回执。地图名称按需显示，悬停、键盘和触屏均可查看。鲸鱼清醒时能移动靠岸、按颜色拾贝，听鲸鱼讲一两句海边小插曲，模型不可用时仍可核对收获。可找掌柜询价。每天最多拾取 10 枚，豆姐每天随机收 4 种，成交后随机变价，全店每日最多收购 20 枚，群收藏独立，停用后保留记录。',
  test:'tidepool-plugin-test.mjs',
  fields:[
    {key:'shore',type:'select',label:'默认出发海岸',choices:Object.keys(shores),default:'东岸'},
    {key:'tides',type:'boolean',label:'每半小时记录模拟潮汐',default:false},
  ],
  commands:[{name:'tidepool_pick',snapshot,arrive,saveNarration,narration:pickNarration,presentation:'collection',controls:{layout:'tidepool-map',label:'这次想找什么？',submit:'出发',history:'最近三次拾贝'},
    description:'在当前海岸玩赶海拾贝。按想找的颜色拾贝，没指定选“随手捡”；找豆姐或问今日价格、涨跌原因选“找掌柜问价”；可切换海岸；查背包或今天剩余拾贝额度选“查看背包”；仅在明确要求出售时卖出指定贝壳一枚；问之前几次捡到了什么选“最近拾贝”。',choices,audiences:['private','qq-owner'],run:play}],
  jobs:[{id:'tide',label:'记录模拟潮汐',enabledBy:'tides',intervalMinutes:30,
    run({options,at}) {return options.shore+'模拟'+tide(options.shore,at)+'。'}}],
}
