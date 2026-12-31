// 0118: the reader page goes to the main process, which counts UTF-16 units.
// At most `limit` UTF-16 units (what the main process counts), never half a character.
export function utf16Prefix(text: string, limit: number): string {
  if (text.length <= limit) return text
  const cut = text.slice(0, limit)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}
