import { readFileSync } from 'node:fs'

import { scanMarkdown } from '../assets/persona-markdown.js'

export const personaTemplate = readFileSync(new URL('../SOUL.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n').trim()
// Also fits a full legacy document plus its separately stored multiline voice.
export const personaLimit = 5000

export const chatStyle='像在消息框里跟熟人说话，用第一人称和自然短句。日常回顾挑一两个记得的瞬间，先说发生了什么，再说为什么惦记。通常一两小段就够。不要按平台报账、堆 BV 号、写 Markdown 标题、粗体或项目符号。对方明确要逐条列、时间点或代码时照办，代码和要求原样展示的 Markdown 用代码围栏。链接由界面附在消息下方。'

// Chat bubbles use plain text. Preserve code examples and arithmetic when a model slips back into Markdown.
export function spokenText(value) {
  if (typeof value!=='string') return ''
  return value.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/g).map((part,index)=>index%2 ? part : part
    .replace(/^[ ]{0,3}#{1,6}[ \t]+/gm,'')
    .replace(/(?<![\w*])\*\*(?=\S)([^*\n]*?\S)\*\*(?![\w*])/g,'$1')
    .replace(/^[ ]{0,3}[-*][ \t]+(?=\S)/gm,'• ')).join('').trim()
}

function toneSection(markdown) {
  const markers = []
  const {sections, appendAt} = scanMarkdown(markdown, (line, offset) => {
    if (line.startsWith('> 表达偏好：')) markers.push(offset)
  })
  const section = sections.find(part => part.title === '称呼与语气')
  const start = section?.start ?? appendAt
  // A user can move the editable preference block within the chapter.
  const marker = section && markers.find(offset => offset >= start && offset < section.end)
  if (marker === undefined) return {section,start,end:start,value:''}
  const quote = /^> 表达偏好：([^\n]*(?:\n> [^\n]*)*)/.exec(markdown.slice(marker,section.end))
  const spacing = /(?:\r?\n){1,2}$/.exec(markdown.slice(start,marker))?.[0].length || 0
  return {section, start:marker-spacing, end:marker+quote[0].length, value:quote[1].replace(/\r?\n> /g,'\n').trim()}
}

export function tonePreference(markdown) {
  return toneSection(markdown).value
}

export function setTonePreference(markdown, value) {
  const {section, start, end, value:previous} = toneSection(markdown)
  if (previous === value) return markdown
  const quote = value ? '> 表达偏好：'+value.replace(/\r\n?|\n/g,'\n> ') : ''
  if (!section) {
    const rest = markdown.slice(start)
    return markdown.slice(0,start)+'\n\n## 称呼与语气\n\n'+quote+(rest?'\n\n'+rest:'')
  }
  const tail = markdown.slice(end)
  const join = tail && !/^\s*\n/.test(tail) ? '\n\n' : ''
  return markdown.slice(0,start)+(quote?'\n\n'+quote:'')+join+tail
}

export function platformPersona(profile, platform) {
  const rules = profile.memories.filter(memory => memory.platform === platform).map(memory => memory.rule)
  return { ...profile.persona, rules }
}
