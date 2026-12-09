import { credentialText } from './chat-tools.mjs'

// Application budgets include tools, messages, output allowance and protocol overhead.
export const contextLimits = {
  private: { window: 32768, turns: 32, material: 3072, output: 1024 },
  qq: { window: 12288, turns: 12, material: 1024, output: 512 },
  search: { window: 6144, output: 160 },
}
export const contextOverhead = 512
// A conservative estimate for typical Chinese/English prose, not the provider's tokenizer.
export const estimateTokens = value => 8 + Math.ceil(Buffer.byteLength(JSON.stringify(value), 'utf8') / 3)

// Always keep whole user/assistant pairs. Reserve the newest two before allocating space to readings.
export function conversationMessages({ scope, system, metadata, materials, materialName, history, current, tools = [] }) {
  const limits = contextLimits[scope]
  const prefix = { role: 'system', content: system }
  const last = { role: 'user', content: current }
  const data = rows => ({ role: 'user', content: JSON.stringify({ ...metadata, [materialName]: rows }) })
  let remaining = limits.window - limits.output - contextOverhead - estimateTokens([prefix, data([]), last, tools])
  const pairs = []
  let end = history.length
  function collectPairs(limit) {
    while (end >= 2 && pairs.length < limit) {
      const pair = history.slice(end - 2, end)
      const sensitive = pair.some(row => credentialText.test(row.content))
      const cost = estimateTokens(pair)
      if (!sensitive && cost > remaining) break
      end -= 2
      if (sensitive) continue
      remaining -= cost
      pairs.push(pair)
    }
  }
  collectPairs(2)
  const rows = []
  let materialBudget = Math.min(limits.material, remaining)
  for (const row of materials) {
    const cost = estimateTokens(JSON.stringify(row))
    if (cost > materialBudget) break
    materialBudget -= cost
    remaining -= cost
    rows.push(row)
  }
  collectPairs(limits.turns)
  return [prefix, data(rows), ...pairs.reverse().flat(), last]
}
