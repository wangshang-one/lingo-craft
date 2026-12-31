// One outstanding drive call across images, recordings and read-aloud.
// Timing out releases the caller only. The disk keeps the slot until it answers.
let tail = Promise.resolve()
let activeUntil = Infinity
export function folderRead<T>(
  work: (current: () => boolean) => Promise<T>,
  fallback: T,
  deadline = performance.now() + 10000
): Promise<T> {
  if (performance.now() >= activeUntil) return Promise.resolve(fallback)
  let expired = false
  const current = () => !expired && performance.now() < deadline
  return new Promise<T>((resolve) => {
    const timer = setTimeout(
      () => {
        expired = true
        resolve(fallback)
      },
      Math.ceil(Math.max(0, deadline - performance.now()))
    )
    tail = tail.then(async () => {
      try {
        if (!current()) return
        activeUntil = deadline
        const answer = await work(current)
        if (current()) resolve(answer)
      } catch {
        /* A missing marker or an unavailable drive. */
      } finally {
        clearTimeout(timer)
        activeUntil = Infinity
        resolve(fallback)
      }
    })
  })
}
