const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ url: string }>) => void) | null
  postMessage(value: unknown): void
}
scope.onmessage = async ({ data }) => {
  try {
    const response = await fetch(data.url)
    if (!response.ok) throw new Error('missing')
    const blob = await response.blob()
    if (blob.size > 10 * 1024 * 1024) throw new Error('large')
    const image = await createImageBitmap(blob)
    const width = image.width,
      height = image.height
    image.close()
    if (!width || !height || width * height > 20_000_000) throw new Error('large')
    scope.postMessage({ ok: true, width, height })
  } catch {
    scope.postMessage({ ok: false })
  }
}
export {}
