// Offsets refer to the original document, including its line endings.
// The optional callback sees ordinary lines only, with their document offsets.
export function scanMarkdown(source, visitLine) {
  const sections = []
  let fence = ''
  let lastFenceStart = source.length
  for (const match of source.matchAll(/[^\n]+/g)) {
    const line = match[0]
    if (fence) {
      const close = /^ {0,3}(`+|~+)\s*$/.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = ''
      continue
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (opening) {
      fence = opening[1]
      lastFenceStart = match.index
      continue
    }
    visitLine?.(line, match.index)
    const heading = /^ {0,3}##[ \t]+(.+?)\s*$/.exec(line)
    if (!heading) continue
    if (sections.length) sections.at(-1).end = match.index
    sections.push({title:heading[1], start:match.index + line.length, end:source.length})
  }
  return {sections, appendAt:fence ? lastFenceStart : source.length}
}

export function soulSections(source) {
  return scanMarkdown(source).sections
}
