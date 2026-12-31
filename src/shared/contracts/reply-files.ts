import { markdownFences } from './markdown-fences'

export const REPLY_FILE_INSTRUCTIONS =
  'When the user requests a downloadable plain-text file, use a top-level Markdown code fence with the exact info string text filename="report.txt". Use a descriptive filename ending in .txt, .md, .csv, .tsv, .json, .yaml, or .yml. Put only the file contents inside the fence. Use a longer fence if the contents contain fence delimiters. Explain the file briefly outside the fence.'

const namePattern = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,100}\.(txt|md|csv|tsv|json|yaml|yml)$/iu
const deviceName = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]) *$/i
export const REPLY_FILE_MAX_BYTES = 98_304

export function replyFileExtension(name: string): string | undefined {
  if (deviceName.test(name.split('.', 1)[0])) return
  return namePattern.exec(name)?.[1].toLowerCase()
}

type ReplyFile = { name: string; content: string }

export function replyFiles(text: string): ReadonlyMap<number, ReplyFile> {
  const files = new Map<number, ReplyFile>()
  for (const fence of markdownFences(text)) {
    if (fence.indented) continue
    const name = /^text filename="([^"]+)"[ \t]*$/.exec(fence.info)?.[1]
    if (!name || !replyFileExtension(name)) continue
    const content = text.slice(fence.contentStart, fence.contentEnd)
    if (new TextEncoder().encode(content).byteLength <= REPLY_FILE_MAX_BYTES)
      files.set(fence.line, { name, content })
  }
  return files
}
