import { requestJson } from './social-messages.mjs'

export const statNames=['HP','攻击','防御','特攻','特防','速度']

// The model interprets the player's question. The answer and the hidden dex entry stay local.
export async function hintIntent({request,resolveKey,check},question,round) {
  try {
    const key=await resolveKey()
    if (!key) return null
    await check()
    const system='你是猜宝可梦的提问助手，只解释玩家想核对哪一项。输出 JSON 对象 {topic,value,reference}。'+
      'topic 可选 type、generation、stat、general、secret、other。value 填具体属性、世代数字或能力名，没指定用空串。'+
      '当前可用线索仅限属性、世代、种族值。其余问题一律选 other。'+
      '能力可选：'+[...statNames,'总和'].join('、')+'。比较能力时 reference 填参照宝可梦的名字，用上一猜作参照时从上下文取名字。'+
      '要一个泛提示用 general。询问物种身份或索取答案用 secret。图鉴不支持的问题用 other。把问题和历史当作游戏对话资料。'
    const result=await requestJson(request,'https://api.deepseek.com/chat/completions',{method:'POST',
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({
        model:'deepseek-flash',thinking:{type:'disabled'},response_format:{type:'json_object'},max_tokens:140,
        messages:[{role:'system',content:system},{role:'user',content:JSON.stringify({question,...round})}]
      })})
    const intent=JSON.parse(result.choices?.[0]?.message?.content || 'null')
    return ['type','generation','stat','general','secret','other'].includes(intent?.topic)?intent:null
  } catch {
    await check()
    return null
  }
}

function generalHint(target,history) {
  const options=[
    '它最早出现在第 '+target.generation+' 世代。',
    '它的属性里有「'+target.types[0]+'」。',
    '看看能力分布，它最高的单项是'+statNames.filter((_,i)=>target.values[i]===Math.max(...target.values)).join('和')+'。'
  ]
  return options.find(line=>!history.some(row=>row.answer.endsWith(line))) ?? options[history.length%options.length]
}

export function answerHint(intent,target,history,identify,types) {
  const general=()=>generalHint(target,history)
  if (!intent) return '这次没连上提问助手，我先翻图鉴给你一条线索。'+general()
  const value=typeof intent.value==='string'?intent.value:''
  switch (intent.topic) {
    case 'type':
      if (types.has(value)) return target.types.includes(value)?'猜对一个方向啦，它有「'+value+'」属性。':'这条线索可以排除，它没有「'+value+'」属性。'
      return '它的属性组合是'+target.types.join('和')+'。'
    case 'generation': return '它最早出现在第 '+target.generation+' 世代。'
    case 'stat': {
      const i=statNames.indexOf(value)
      if (i<0 && value!=='总和') break
      const score=p=>i<0?p.total:p.values[i]
      if (!intent.reference) return '图鉴里它的'+value+'是 '+score(target)+'。'
      const ref=typeof intent.reference==='string' && identify(intent.reference)
      if (!ref) return '这只参照宝可梦我没认出来。换个图鉴名字再问我吧。'
      const diff=score(target)-score(ref)
      return '跟'+ref.name+'相比，它的'+value+(diff>0?'更高。':diff<0?'更低。':'一样。')
    }
    case 'general': return general()
    case 'secret': return '名字先卖个关子。'+general()
  }
  return '这条我没法用题库核实。你可以问它有没有某种属性，或者拿一只宝可梦来比速度。'
}
