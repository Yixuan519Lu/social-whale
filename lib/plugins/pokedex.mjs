import { randomInt, randomUUID } from 'node:crypto'
import records from '../data/pokemon-dex.json' with { type: 'json' }
import { answerHint, hintIntent, statNames as stats } from '../pokemon-hints.mjs'

const limit=10
const national='全国图鉴', kanto='第一世代'
const rules='属性组合相同算命中，只重合一项算近似。单项种族值相差 10 以内、总和相差 30 以内、世代相邻算近似。箭头指向谜底。'
const welcome='我藏好了一只宝可梦。先报个名字试试？你有 10 次机会。'
const dex=new Map(records.map(([id,name,traditional,english,generation,types,values])=>[id,{
  id,name,traditional,english,generation,types,values,total:values.reduce((sum,n)=>sum+n,0)
}]))
const key=s=>s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/[ .’'‐‑-]/gu,'')
const names=new Map()
for (const entry of dex.values()) {
  for (const name of [entry.name,entry.traditional,entry.english]) names.set(key(name),entry)
}

function identify(text) {
  const number=/^#?(\d{1,4})$/.exec(text.normalize('NFKC'))
  return number?dex.get(Number(number[1])):names.get(key(text))
}
function suggest(text) {
  const prefix=key(text)
  if (!prefix) return []
  return [...dex.values()].filter(p=>[p.name,p.traditional,p.english].some(n=>key(n).includes(prefix))).slice(0,5).map(p=>p.name)
}
function numeric(label,value,target,tolerance) {
  const delta=target-value
  return {label,value:String(value),state:delta===0?'命中':Math.abs(delta)<=tolerance?'近似':'不符',direction:delta>0?'↑':delta<0?'↓':''}
}
export function comparePokemon(guess,target) {
  const common=guess.types.filter(t=>target.types.includes(t))
  const exact=common.length===guess.types.length && common.length===target.types.length
  const typing={label:'属性',value:guess.types.join(' / '),state:exact?'命中':common.length?'近似':'不符',
    detail:!exact && common.length?'含「'+common.join('、')+'」':''}
  return [typing,numeric('世代',guess.generation,target.generation,1),numeric('总和',guess.total,target.total,30),
    ...stats.map((name,i)=>({...numeric(name,guess.values[i],target.values[i],10),group:'六项种族值'}))]
}
function fresh(range,previous) {
  const pool=records.filter(row=>row[0]!==previous && (range!==kanto || row[4]===1))
  return {id:randomUUID(),target:pool[randomInt(pool.length)][0],range,guesses:[]}
}
function finished(round) {
  return round && (round.guesses.includes(round.target) || round.guesses.length>=limit)
}
function board(round,caption,suggestions=[],focusId) {
  const target=round && dex.get(round.target)
  const history=(round?.guesses ?? []).map(id=>({name:dex.get(id).name,clues:comparePokemon(dex.get(id),target)}))
  const focus=focusId===undefined?history.at(-1):history.find(row=>row.name===dex.get(focusId).name)
  const marks=focus ? focus.clues.map(c=>c.label+' '+c.value+' '+c.state+(c.detail?'（'+c.detail+'）':'')+(c.direction || '')).join('；') : ''
  const comparison=focus?focus.name+'｜'+marks:''
  return {caption,rules,history,comparison,focus:focus?.name,suggestions,progress:'已猜 '+history.length+'/'+limit,
    roundId:round?.id,hints:currentHints(round),question:{prefix:askPrefix,label:'问鲸鱼',placeholder:'它的速度比皮卡丘高吗？'},reset,
    range:round?.range,next:finished(round)?'下一题':undefined}
}
function reply(round,caption,suggestions,focusId) {
  const card=board(round,caption,suggestions,focusId)
  return {summary:[caption,card.comparison,...card.suggestions].filter(Boolean).join('\n'),board:card}
}
function ending(round) {
  const name=dex.get(round.target).name
  return round.guesses.includes(round.target)?'猜中了，就是'+name+'！一共用了 '+round.guesses.length+' 次。':'十次机会用完了，这题我藏的是'+name+'。'
}
const typeNames=new Set([...dex.values()].flatMap(p=>p.types))
const askPrefix='提问：'
const reset='重置题目'
function currentHints(round) {
  return (round?.hints ?? []).filter(row=>row.topic)
}
function changed(current) {
  return reply(current,'题目已经换了，看看这题的新进度吧。')
}
function hintReply(state,answer) {
  const result=reply(state,answer)
  result.summary=answer
  result.board.comparison=''
  return result
}
async function askHint(ctx,question) {
  const start=ctx.round(current=>{
    if (ctx.roundId && current?.id!==ctx.roundId) return {result:{reply:changed(current)}}
    const state=current ?? fresh(ctx.options.range)
    if (finished(state)) return {result:{reply:reply(state,ending(state))}}
    if (!question) return {result:{reply:reply(state,'你想打听哪条线索？')}}
    const cached=currentHints(state).find(row=>row.question===question)
    if (cached) return {result:{reply:hintReply(state,cached.answer)}}
    const migrate=!state.id
    if (migrate) state.id=randomUUID()
    return {state:!current || migrate?state:undefined,result:{id:state.id,context:{
      guesses:state.guesses.map(id=>dex.get(id).name),history:currentHints(state).slice(-3)
    }}}
  })
  if (start.reply) return start.reply
  const intent=await hintIntent(ctx,question,start.context)
  await ctx.check()
  return ctx.round(current=>{
    if (current?.id!==start.id) return {result:changed(current)}
    if (finished(current)) return {result:reply(current,ending(current))}
    const history=currentHints(current)
    const cached=history.find(row=>row.question===question)
    if (cached) return {result:hintReply(current,cached.answer)}
    const answer=answerHint(intent,dex.get(current.target),history,identify,typeNames)
    // A temporary model failure can be retried by asking the same question again.
    if (!intent) return {result:hintReply(current,answer)}
    current.hints=[...(current.hints ?? []),{question,answer,topic:intent.topic}].slice(-12)
    return {state:current,result:hintReply(current,answer)}
  })
}

async function play(ctx) {
  const {input,options,round,check}=ctx
  await check()
  const text=input.trim()
  if (text.startsWith(askPrefix)) return askHint(ctx,text.slice(askPrefix.length).trim())
  return round(current=>{
    if (ctx.roundId && current?.id!==ctx.roundId) return {result:changed(current)}
    if (!text || text==='查看进度') {
      if (!current) {
        const state=fresh(options.range)
        return {state,result:reply(state,welcome)}
      }
      const caption=finished(current)?ending(current):current?.guesses.length?'接着猜吧，上次的线索还在。':welcome
      if (!current.id) {current.id=randomUUID();return {state:current,result:reply(current,caption)}}
      return {result:reply(current,caption)}
    }
    if (text===reset || text==='下一题') {
      if (text!==reset && current && !finished(current)) return {result:reply(current,'这题还在，接着猜一个名字吧。')}
      const state=fresh(options.range,current?.target)
      return {state,result:reply(state,'新题准备好了，你想先猜谁？')}
    }
    if (finished(current)) return {result:reply(current,ending(current)+' 想再玩可以选「下一题」。')}
    const guess=identify(text)
    if (!guess) return {result:reply(current,'我没认出这个名字。可以用简繁中文、英文或全国图鉴编号，这次不计数。',suggest(text))}
    if (current?.guesses.includes(guess.id)) return {result:reply(current,'你已经猜过'+guess.name+'了，这次不计数。',[],guess.id)}
    const state=current ?? fresh(options.range)
    state.guesses.push(guess.id)
    const caption=finished(state)?ending(state):'我把'+guess.name+'和谜底对过了，还剩 '+(limit-state.guesses.length)+' 次。'
    return {state,result:reply(state,caption)}
  })
}

export default {
  schema:1,id:'pokedex',category:'game',name:'猜宝可梦',description:'猜宝可梦，问鲸鱼要线索。',
  help:'输入宝可梦的名字或全国图鉴编号，点「猜一只」。对照属性、世代和能力调整下一猜。点「问鲸鱼」可提问，不占十次猜测。「重置题目」随时换题，结算后可点「下一题」。',
  entry:'command',defaultEnabled:false,panels:[],actions:[],tools:[],access:['本地宝可梦图鉴','当前个人或 QQ 群的猜谜进度','提问时最多一次 DeepSeek 请求'],
  data:'SQLite 分范围保存当前题目、最多十次有效猜测及最近十二条提示问答。',
  acceptance:'属性与种族值按本地图鉴核对。进行中可重置换题，提问不扣猜测次数，回包按题隔离；重开能接着猜。',
  test:'pokedex-plugin-test.mjs',
  fields:[{key:'range',label:'新题的谜底范围',type:'select',choices:[national,kanto],default:national}],
  commands:[{name:'pokedex_guess',presentation:'scorecard',controls:{label:'宝可梦名字或全国图鉴编号',placeholder:'皮卡丘、Pikachu 或 #25',submit:'猜一只'},description:'玩猜宝可梦。把玩家猜的单个宝可梦名字或全国图鉴编号交给工具；开场或回顾传“查看进度”，玩家明确要放弃本题换谜底传“重置题目”，结算后再玩传“下一题”。问线索时传“提问：”加玩家的原问题，问身份也只算提问。',
    audiences:['private','qq-owner'],run:play}],
}
