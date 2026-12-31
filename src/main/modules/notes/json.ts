// Note input is JSON text. Validate syntax with the native parser, then inspect
// tokens to reject duplicate keys before they can silently lose saved content.
export class NoteFormatError extends Error {
  constructor(
    readonly code: string,
    readonly location: string,
    readonly unsupported = false
  ) {
    super(`${code} at ${location}`)
  }
}

export function parseNoteJson(raw: string, maxCodeUnits: number, maxDepth: number): unknown {
  if (raw.length > maxCodeUnits) throw new NoteFormatError('size_limit', '$')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new NoteFormatError('invalid_json', '$')
  }
  const stack: { keys: Set<string> | null; key: boolean }[] = []
  for (const match of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]|[^\s{}\[\]:,]+/g)) {
    const token = match[0]
    if (token === '{' || token === '[') {
      stack.push({ keys: token === '{' ? new Set() : null, key: token === '{' })
      if (stack.length > maxDepth) throw new NoteFormatError('depth_limit', '$')
    } else if (token === '}' || token === ']') stack.pop()
    else if (token === ',') {
      const frame = stack.at(-1)
      if (frame?.keys) frame.key = true
    } else if (token.startsWith('"')) {
      const frame = stack.at(-1)
      if (frame?.keys && frame.key) {
        const key = JSON.parse(token) as string
        if (frame.keys.has(key)) throw new NoteFormatError('duplicate_property', '$')
        frame.keys.add(key)
        frame.key = false
      }
    }
  }
  return parsed
}

export function freezeNoteValue<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeNoteValue(item)
    Object.freeze(value)
  }
  return value
}
