import { createHash, randomInt, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { requestJson } from './social-messages.mjs'

export const shopkeeper={name:'豆姐',portrait:'/dsh-whale/doujie.webp'}

export const dailyBuyLimit = 20
const dailyKinds = 4
function buyingList(day, items) {
  // A stable daily draw also gives already-open, pre-upgrade price sheets the same list on every host.
  const rank = item => createHash('sha256').update(day + '/' + item.id).digest('hex')
  return items.map(item => ({id:item.id, rank:rank(item)})).sort((a,b) => a.rank.localeCompare(b.rank)).slice(0,dailyKinds).map(item=>item.id)
}

function offersFor(last) {
  const low=Math.max(1,last-2), high=Math.min(12,last+2)
  const first=randomInt(low,high+1)
  const other=randomInt(low,high)
  return [first,other>=first?other+1:other]
}

// Cached price sheets may contain a greeting signed with the former name.
export function displayBook(book) {
  if (!book) return book
  const rename=text=>text.replaceAll('阿岚',shopkeeper.name)
  return {...book,purchased:book.purchased ?? 0,buying:book.buying ?? buyingList(book.day,book.quotes),greeting:rename(book.greeting),quotes:book.quotes.map(q=>({...q,reason:rename(q.reason)}))}
}

// Called inside the transaction that also removes the shell and credits its owner.
export function recordPurchase(book, quote) {
  book.purchased++
  const opening = quote.openingPrice ?? quote.price
  const low = Math.max(1, opening - 2), high = Math.min(12, opening + 2)
  const draw = randomInt(low, high)
  const next = draw >= quote.price ? draw + 1 : draw
  Object.assign(quote, {openingPrice:opening, last:quote.price, price:next, revision:(quote.revision ?? 0)+1,
    reason:'这一枚已经收下啦，下一枚的收购价'+(next>quote.price?'涨到':'调低到')+next+'枚金币。'})
}

const instructions = [
  '你叫'+shopkeeper.name+'，是岸边小铺的收贝掌柜，留着深色短发，系着红围巾。鲸鱼是来赶海和询价的客人。你只扮演掌柜。',
  '给这个虚构小游戏编一个今日市况，给今日收购清单中的贝壳逐项定收购价，只谈今天收的品种。单位为整数金币。',
  '比较上次开市价 last 和基础价 base，从该品种随机抽出的两个候选报价 offers 中选一个整数。',
  '理由须贴合品种：退潮露出更多同类贝壳、库存充裕可压价；节庆订单、特定花纹需求或采集变难可抬价；供需平稳可照旧。',
  '你可以虚构本岛潮市的小故事，勿声称掌握玩家交易量、真实天气或真实订单。让价格方向与理由一致。',
  'greeting 是对来问价的鲸鱼说的一句招呼。reason 用掌柜的第一人称，简短说清这款为何涨、跌或持平。',
  '只输出 JSON {"greeting":"…","quotes":[{"id":"输入中的id","price":整数,"reason":"…"}]}。每种恰好一次。'
].join('\n')

export async function quoteMarket({shared,day,resolveKey,request,check},catalog) {
  const token=randomUUID()
  let previous
  for (;;) {
    await check()
    const claim=shared(s=>{
      if (s?.book?.day===day) return {result:{book:s.book}}
      if (s?.book?.day>day) throw Error('潮市已经换日，请重新问价。')
      if (s?.lease && s.until>Date.now()) return {result:{busy:true}}
      return {state:{book:s?.book,lease:token,until:Date.now()+30000},result:{previous:s?.book}}
    })
    if (claim.book) return claim.book
    if (!claim.busy) {previous=claim.previous;break}
    await wait(200)
  }
  try {
    const buying=buyingList(day,catalog)
    const rows=catalog.map(s=>({...s,last:previous?.quotes.find(q=>q.id===s.id)?.price ?? s.base}))
    const active=rows.filter(s=>buying.includes(s.id)).map(s=>({...s,offers:offersFor(s.last)}))
    const quotes=rows.map(s=>{
      const offer=active.find(a=>a.id===s.id)
      return {id:s.id,last:s.last,price:offer?.offers[0] ?? s.last,reason:offer?'今天按店里的备用价收。':'今日歇收。'}
    })
    let book={day,buying,source:'备用报价',greeting:'今天只收价牌上这几种，别的先替你留在背包里。',quotes}
    try {
      const key=await resolveKey?.()
      if (key) {
        await check()
        const data=await requestJson(request,'https://api.deepseek.com/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
          body:JSON.stringify({model:'deepseek-flash',thinking:{type:'disabled'},max_tokens:1200,response_format:{type:'json_object'},
            messages:[{role:'system',content:instructions},{role:'user',content:JSON.stringify({day,previousDay:previous?.day,items:active})}]})})
        const raw=JSON.parse(data.choices[0].message.content)
        if (typeof raw.greeting!=='string' || !raw.greeting.trim() || raw.quotes?.length!==active.length) throw Error('不完整的报价')
        const chosen=active.map(s=>{
          const q=raw.quotes.find(x=>x.id===s.id)
          if (!s.offers.includes(q?.price) || typeof q.reason!=='string' || !q.reason.trim()) throw Error('无效的报价')
          return {id:s.id,price:q.price,last:s.last,reason:q.reason.slice(0,100)}
        })
        book={day,buying,source:'掌柜定价',greeting:raw.greeting.slice(0,100),quotes:quotes.map(q=>chosen.find(c=>c.id===q.id) ?? q)}
      }
    } catch { /* The same day's local offers apply while the shopkeeper is offline. */ }
    await check()
    return shared(s=>{
      if (s?.book?.day===day) return {result:s.book}
      if (s?.lease!==token) throw Error('掌柜正在重新核价，请再问一次。')
      return {state:{book},result:book}
    })
  } catch(err) {
    shared(s=>s?.lease===token?{state:{book:s.book},result:null}:{result:null})
    throw err
  }
}
