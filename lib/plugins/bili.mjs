import { tool, string } from '../model-tool.mjs'
import { action,feedActions,replyAction,roaming,rule } from '../plugin-actions.mjs'
import { ProfileError } from '../profile-error.mjs'
import { calendarDay,timeWindows } from '../whale-routine.mjs'
import { biliAdapter } from '../social-messages.mjs'
export const dailyShareLimit=2
const withinWindow=rule('在观影时段内',(state,at)=>{
  const minutes=Math.floor((at/60000+480)%1440)
  return timeWindows(state.routine.windows).some(w=>minutes>=w.start && minutes<w.end)
})
const actionRules=[
  ...feedActions('bili','B 站','按作息挑视频',rule('每日自动观影上限大于零',s=>s.routine.dailyVideos>0),withinWindow),
  action('watch.bili','读字幕和画面、写观影日记','B 站'),
  action('share.bili','主动分享观影发现','B 站',roaming('bili'),rule('已开启主动分享',s=>s.routine.share),
    rule('有字幕或画面依据，每天最多 '+dailyShareLimit+' 条')),
  replyAction('bili','B 站'),
]
const channel={label:'B 站',create:({secret,request})=>biliAdapter(secret,request)}

const read=(call,ctx)=>import('../runtime/video-conversation.mjs').then(m=>m.readVideo(call,ctx))
const modelTools=[
  {schema:tool('browse_game_chart','查 B 站当前游戏分区排行榜。问最近有啥热门游戏视频、逛逛 B 站热门游戏视频时用它；逛或挑一条用 watch，只想看榜单条目用 list。',{mode:{type:'string',enum:['watch','list']}}), replacesBrowse:true, audiences:['private','qq-owner'], action:call=>call.mode==='list'?'browse.bili':'watch.bili',read},
  {schema:tool('choose_video','按类别或兴趣挑一条新视频，读字幕或画面再回来聊。一般的“再看看别的游戏视频”“换一个”“刷 B 站”选它。明确要游戏热门时选 browse_game_chart。query 是想看的类别；换一个沿用当前类别可传空串。',{query:{type:'string',maxLength:90}}), audiences:['private','qq-owner'], action:()=>'watch.bili',read},
  {schema:tool('discuss_video','接着聊当前视频，包括“哪里有意思”“刚才你看到什么”“为什么分享给我”。沿用当前视频，不重新搜。'), audiences:['private','qq-owner'], action:()=>'diary',historyOnly:true,read},
  {schema:tool('watch_video', '深入看一条 B 站视频或回答刚看视频的具体问题，沿用上下文的 BV 号。', {bvid:{...string(12,'来源中的完整 BV 号'),pattern:'^BV[A-Za-z0-9]{10}$'}, question:{type:'string',maxLength:300,description:'具体追问；只要求看视频时给空字符串'}}), audiences:['private'], action:()=>'watch.bili',read},
]
const feed = {
  read,
  handlesRoaming:({life})=>Boolean(life),
  shareLimit:dailyShareLimit,
  order:20,
  label: 'B 站', scope: '视频评论', credential: 'DSHW_BILI_SESSDATA', cookie: 'SESSDATA',
  identityUrl: 'https://api.bilibili.com/x/web-interface/nav',
  identity: payload => payload?.code === 0 && payload.data?.isLogin && payload.data.mid
    ? { uid: String(payload.data.mid), nickname: String(payload.data.uname || '') } : null,
  loggedOut: payload => payload?.code===-101 || (payload?.code===0 && payload.data?.isLogin===false),
  rows: payload => payload.code === 0 ? (Array.isArray(payload.data) ? payload.data : payload.data?.item) : null,
  item(row) {
    const id = String(row.bvid)
    if (!/^BV[A-Za-z0-9]{10}$/.test(id) || (row.goto && row.goto !== 'av') || row.business_info?.ad_info) return null
    return { id, title: row.title, description: row.desc, topic: String(row.tname || ''), author: String(row.owner?.name || ''), url: 'https://www.bilibili.com/video/' + id + '/' }
  },
  itemLabel:'视频', watch:true, hosts:['www.bilibili.com','m.bilibili.com','bilibili.com'], datedSearchHost:'bilibili.com',
  path:/^\/video\/(BV[A-Za-z0-9]{10})\/?$/, link:id=>'https://www.bilibili.com/video/'+id+'/',
  dailyEvidence({activity,since,counts,clean}) {
    const rows=[]
    for (const video of activity.interests.videos(since)) {
      counts?.read.add(video.id)
      const marks=(JSON.parse(video.marks || '[]') || []).filter(m=>clean(m?.note,180)).slice(0,4)
      if (!marks.length) {
        if (counts) counts.noMarks++
        continue
      }
      // Older diaries already carry a model-produced topic, insight and sourced marks.
      const candidates=video.candidates==null?(video.topic && video.insight?[{topic:video.topic,reason:video.insight}]:[]):JSON.parse(video.candidates)
      if (!candidates?.length) continue
      rows.push({source:'video',id:video.id,at:video.at,title:video.title,forum:video.category || '',auto:video.origin==='background',material:{candidates,marks}})
    }
    return rows
  },
  urls(prefs,sequence,explore) {
    const home='https://api.bilibili.com/x/web-interface/index/top/feed/rcmd?ps=20&fresh_type=3'
    const seed=prefs.videos[sequence % Math.min(3,prefs.videos.length || 1)]
    return [!explore && seed?'https://api.bilibili.com/x/web-interface/archive/related?bvid='+seed:home,home]
  },
}

export default {
  feed,
  schema: 1,
  id: "bili",
  category: "game",
  name: "刷 B 站",
  description: "挑视频、写观影手账，也能分享给你。",
  help: "点开感兴趣的视频，选「陪鲸鱼看视频」一起看，观影记录会存进手账。也可以先听听鲸鱼的看法，或打开原视频。",
  defaultEnabled: true,
  entry: "feed",
  readingSources: ["video"],
  panels: ["account","browsing","tasks"],
  actionRules,
  actions: actionRules.map(a=>a.id),
  channel,
  taskPanel:'bili-tasks.js',
  assets:[{name:'bili-tasks.js',file:'assets/bili-tasks.js',type:'application/javascript; charset=utf-8'}],
  onTick:{action:'watch.bili',run({life,roaming},active) { if (life && roaming) return life.tick(active) }},
  taskStatus({activity,life,profile,today,day}) {
    return {viewing:{today,used:activity.life.watchedOn(today),limit:profile.routine.dailyVideos},
      recentRounds:activity.life.recentRounds(),...life.schedule(day)}
  },
  operations:[
    {name:'lifeBook',access:'archive',run({input,life}) {
      if (input.day!==undefined && !calendarDay(input.day)) throw new ProfileError('日期无效')
      return life.book(input.day)
    }},
    {name:'watchVideo',action:'watch.bili',async run({input,life}) {
      try { return {report:await life.watch(input.bvid)} }
      catch (err) {
        if (err instanceof ProfileError) throw err
        throw new ProfileError(err.publicMessage || '视频深读暂时无法完成，请检查账号和模型连接',502)
      }
    }},
    {name:'forgetVideoMemory',access:'archive',run({input,activity}) {
      if (typeof input.topic!=='string' || !input.topic || input.topic.length>32) throw new ProfileError('记忆主题无效')
      activity.life.forget(input.topic)
      return {}
    }},
  ],
  runtime:()=>import('../runtime/bili.mjs'),
  credentials:[{key:'DSHW_BILI_CSRF',label:'B 站 bili_jct',pattern:/^[a-f0-9]{32}$/i}],
  routing:'普通选片或换一个用 choose_video，追问当前视频用 discuss_video。只有明确指定 BV 号看片时使用 watch_video。B 站游戏热门是平台榜单，用 browse_game_chart。比如“去找找最近有啥热门的游戏视频或者讨论”，可直接从游戏榜挑一条；明确还想看贴吧讨论时可同时搜贴吧。接着游戏榜说“换一个”可继续看榜。',
  modelTools,
  tools:modelTools.map(t=>t.schema.function.name),
  access: ["B 站公开内容","已绑定账号的通知、私信和评论"],
  data: "观影、兴趣、分享回执保存在原 SQLite，账号使用 DSH 凭据服务。",
  acceptance: "停用后不看片、不轮询、不补发；观影限额、实绩及接话权限可查。私域深读凭有效标注更新标签，设置和浏览页展示同一偏好。",
  test: "whale-life-test.mjs",
}
