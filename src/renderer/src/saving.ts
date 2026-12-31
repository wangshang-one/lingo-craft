import type { ReviewApi, ReviewCard, ReviewSubmission } from '../../shared/contracts/review'
import type { AssessRequest, AssessResult, SpeechApi } from '../../shared/contracts/speech'
import type { FolderApi } from '../../shared/contracts/folder'

type Save = () => Promise<boolean>

// One owner per request, independent of which page is mounted. A local
// acknowledgement can settle a write while its assessment is still running.
type Refusal = 'record_newer' | 'gone' | 'stale' | 'invalid_request'
type Outcome = 'saved' | 'retry' | Refusal
interface Entry<T> {
  value: T
  status: Outcome | 'writing'
  write: () => Promise<Outcome>
  running?: { saved: Promise<void>; finished: Promise<boolean> }
  resolve?: () => void
}
class WindowWrites<T> {
  private entries = new Map<string, Entry<T>>()
  private listeners = new Set<() => void>()
  private version = 0
  snapshot = () => this.version
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private changed() {
    this.version++
    for (const listener of this.listeners) listener()
  }
  first() {
    return this.entries.values().next().value
  }
  find(matches: (value: T) => boolean) {
    return [...this.entries.values()].find((entry) => matches(entry.value))
  }
  discard(id: string) {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    entry.resolve?.()
    this.changed()
  }
  start(id: string, value: T, write: () => Promise<Outcome>) {
    if (!this.entries.has(id)) this.entries.set(id, { value, write, status: 'retry' })
    return this.retry(id)
  }
  retry(id: string): Promise<boolean> {
    const entry = this.entries.get(id)
    if (!entry) return Promise.resolve(true)
    return this.run(id, entry).finished
  }
  private run(id: string, entry: Entry<T>) {
    if (entry.running) return entry.running
    if (entry.status !== 'retry') {
      return { saved: Promise.resolve(), finished: Promise.resolve(false) }
    }
    entry.status = 'writing'
    // Closing waits for local storage. The page also waits for the assessment reply.
    const saved = new Promise<void>((resolve) => {
      entry.resolve = resolve
    })
    const finished = entry
      .write()
      .catch((): Outcome => 'retry')
      .then((status) => {
        if (this.entries.get(id) !== entry) return true
        if (status === 'saved') {
          this.discard(id)
          return true
        }
        entry.status = status
        entry.running = undefined
        entry.resolve?.()
        this.changed()
        return false
      })
    entry.running = { saved, finished }
    this.changed()
    return entry.running
  }
  writing() {
    return [...this.entries.values()].flatMap((entry) =>
      entry.running ? [entry.running.saved] : []
    )
  }
  save() {
    return [...this.entries].map(([id, entry]) => this.run(id, entry).saved)
  }
}

export class PageSaves {
  readonly answers = new WindowWrites<{ input: ReviewSubmission; card: ReviewCard }>()
  readonly recordings = new WindowWrites<Omit<AssessRequest, 'audio'>>()
  private readonly positions = new Map<string, Promise<boolean>>()
  // An older reply must never veto a newer place saved for the same resource.
  position(resourceId: string, write: Promise<boolean>) {
    this.positions.set(resourceId, write)
    void write.then((ok) => {
      if (ok && this.positions.get(resourceId) === write) this.positions.delete(resourceId)
    })
  }
  private refusals = 0
  refusedPosition() {
    this.refusals++
  }
  refusal: Refusal | null = null
  answer(review: ReviewApi, input: ReviewSubmission, card: ReviewCard) {
    return this.answers.start(input.requestId, { input, card }, async () => {
      this.refusal = null
      const reply = await review.submit(input)
      if (reply.ok) return 'saved'
      if (reply.code === 'failed' || reply.code === 'database_unavailable') return 'retry'
      this.refusals++
      this.refusal = reply.code === 'not_found' ? 'gone' : reply.code
      return 'saved'
    })
  }
  recording(
    speech: SpeechApi,
    target: Omit<AssessRequest, 'audio'>,
    prepare: () => Promise<AssessRequest | null>,
    show: (result: AssessResult) => void
  ) {
    const id = target.requestId
    let input: AssessRequest | null = null
    return this.recordings.start(id, target, async () => {
      // A recorder can be stopped once. Keep the resulting bytes across retries.
      input ??= await prepare()
      if (!input) return 'saved'
      const off = speech.onSaved?.((saved) => {
        if (saved === id) this.recordings.discard(id)
      })
      try {
        const result = await speech.assess(input)
        show(result)
        if (result.ok) return 'saved'
        if (result.code === 'not_found') return 'gone'
        if (result.code === 'record_newer' || result.code === 'invalid_request') return result.code
        return 'retry'
      } finally {
        off?.()
      }
    })
  }
  private readonly pages = new Set<Save>()
  private readonly drafts = new Set<() => boolean>()
  draft(held: () => boolean) {
    this.drafts.add(held)
    return () => {
      this.drafts.delete(held)
    }
  }

  private attempt = 0
  private stopped = false

  register(save: Save) {
    this.pages.add(save)
    return () => {
      this.pages.delete(save)
    }
  }

  // A page can go away while its last write is still waiting for a reply.
  leaving(save: Save) {
    const remove = this.register(save)
    void save().then(
      (ok) => {
        if (ok) remove()
      },
      () => {}
    )
  }

  connect(
    api: Pick<FolderApi, 'onSave' | 'saved' | 'onResume'>,
    lock: (locked: boolean) => Promise<boolean>
  ) {
    const resume = () => {
      this.attempt++
      this.stopped = false
      void lock(false)
    }
    const stop = api.onSave(async (id) => {
      const token = ++this.attempt
      this.stopped = true
      let ok = false
      try {
        const before = this.refusals
        const ready = await lock(true)
        if (token !== this.attempt) return
        const [results] = await Promise.all([
          Promise.all([...this.pages].map(async (save) => save())),
          ...this.answers.save(),
          ...this.recordings.save(),
          ...this.positions.values()
        ])
        // A time limit can end a recording while a different page saves.
        // Wait for its local reply too, without retrying a failed write twice.
        while (token === this.attempt) {
          const writing = [...this.answers.writing(), ...this.recordings.writing()]
          if (!writing.length) break
          await Promise.all(writing)
        }
        ok =
          ready &&
          before === this.refusals &&
          results.every(Boolean) &&
          !this.answers.first() &&
          !this.recordings.first() &&
          !this.positions.size &&
          ![...this.drafts].some((held) => held())
      } catch {
        ok = false
      }
      if (token === this.attempt) await api.saved(id, ok).catch(() => {})
    })
    const off = api.onResume(resume)
    return () => {
      stop()
      off()
      resume()
    }
  }

  get locked() {
    return this.stopped
  }
}

export const pageSaves = new PageSaves()
