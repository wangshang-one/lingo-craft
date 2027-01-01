export function fileName(original: string, room: number) {
  const clean = original
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cs}]/gu, '')
    .normalize('NFC')
    .replace(/[. ]+$/u, '')
  const ending = /\.[^.]+$/u.exec(clean)?.[0] ?? ''
  const suffix = ending.length < room ? ending : ''
  const base = clean.slice(0, clean.length - suffix.length).replace(/^[. ]+/u, '')
  const cut = (text: string) =>
    text
      .slice(0, room - suffix.length)
      .replace(/[\uD800-\uDBFF]$/u, '')
      .replace(/[. ]+$/u, '')
  let stem = cut(base)
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(stem)) stem = cut('_' + stem)
  return stem ? stem + suffix : suffix ? cut('file') + suffix : 'file.pdf'
}

export function materialPath(path: string) {
  const parts = path.split('/')
  if (parts.length !== 4 || parts[0] !== 'files' || !['pdf', 'audio', 'videos'].includes(parts[1]))
    return false
  return (
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(parts[2]) &&
    fileName(parts[3], 120) === parts[3]
  )
}
