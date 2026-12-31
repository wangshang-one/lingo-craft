// 0118: an imported dictionary's entry HTML as plain text for the assistant.
// Nothing is rendered: markup, scripts and styles are dropped, and the length is capped.

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

function decodeEntity(match: string, name: string): string {
  if (name[0] === '#') {
    const code =
      name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : match
  }
  return ENTITIES[name.toLowerCase()] ?? match
}

export function htmlText(html: string, limit: number): { text: string; truncated: boolean } {
  const text = html
    .slice(0, limit * 20)
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n[\n ]*/g, '\n')
    .trim()
  const characters = Array.from(text)
  return {
    text: characters.slice(0, limit).join(''),
    truncated: characters.length > limit || html.length > limit * 20
  }
}
