// Display only the top-level markdown string. A partial response is never
// parsed as an action, a tool request or a proposed editor update.
export function replyPreview(raw: string): string {
  const text = raw.trimStart().replace(/^```(?:json)?\s*\n/i, '')
  if (!text.startsWith('{')) return ''
  let depth = 1
  for (let i = 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{' || ch === '[') depth++
    if (ch === '}' || ch === ']') depth--
    if (depth < 1) return ''
    if (ch !== '"') continue
    const start = i
    while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++
    if (depth !== 1 || text.slice(start, i + 1) !== '"markdown"') continue
    const prefix = /^\s*:\s*"/.exec(text.slice(i + 1))
    if (!prefix) continue
    const from = i + prefix[0].length
    let end = from + 1
    while (end < text.length && text[end] !== '"') {
      if (text[end] === '\\') {
        const length = text[end + 1] === 'u' ? 6 : 2
        if (end + length > text.length) break
        end += length
      } else end++
    }
    try { return JSON.parse(text.slice(from, end) + '"') as string } catch { return '' }
  }
  return ''
}
