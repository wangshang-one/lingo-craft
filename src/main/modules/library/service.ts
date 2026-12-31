import type { LibraryApi, LibraryResult, LibrarySnapshot } from '../../../shared/contracts/library'
import type { UiLocale } from '../../../shared/contracts/preferences'

export interface LibrarySettings {
  readRoot(): Promise<string | null>
  writeRoot(root: string): Promise<void>
}
export interface LibraryDependencies {
  settings: LibrarySettings
  scan(root: string): Promise<LibrarySnapshot>
  pickDirectory(locale?: UiLocale): Promise<string | null>
  whose(root: string): Promise<'this' | 'other' | 'unknown'>
}

const otherLibrary: LibraryResult = {
  ok: false,
  code: 'library-other',
  message: '这个文件夹属于另一个资料库，请选择本资料库的文件夹。'
}

export function createLibraryService(
  dependencies: LibraryDependencies
): LibraryApi & { known(): Promise<LibraryResult> } {
  let root: string | null = null
  let state: LibraryResult = { ok: true, library: null }
  let lastGood: LibraryResult | undefined
  let initialization: Promise<void> | undefined
  let busy: 'choose' | 'search' | null = null
  let followUp: ((result: LibraryResult) => void)[] = []

  async function search(folder: string): Promise<LibraryResult> {
    const before = await dependencies.whose(folder)
    if (before === 'other') return otherLibrary
    if (before === 'unknown') throw Error('Folder unavailable')
    const library = await dependencies.scan(folder)
    const after = await dependencies.whose(library.root)
    if (after === 'other') return otherLibrary
    if (after === 'unknown') throw Error('Folder unavailable')
    return { ok: true, library }
  }

  function publish(result: LibraryResult): LibraryResult {
    state = result
    if (result.ok && result.library) lastGood = result
    return state
  }

  async function initialize(): Promise<void> {
    if (!initialization)
      initialization = (async () => {
        try {
          root = await dependencies.settings.readRoot()
        } catch {
          state = {
            ok: false,
            code: 'settings-unreadable',
            message: '资料库设置无法读取，请重新选择文件夹。'
          }
          return
        }
        if (!root) return
        try {
          publish(await search(root))
        } catch {
          state = {
            ok: false,
            code: 'library-unavailable',
            message: '上次使用的资料库暂时不可用，请连接磁盘或重新选择。'
          }
        }
      })()
    await initialization
  }

  async function exclusive(
    kind: 'choose' | 'search',
    operation: () => Promise<LibraryResult>
  ): Promise<LibraryResult> {
    if (busy === 'search' && kind === 'search') {
      return new Promise<LibraryResult>((answer) => followUp.push(answer))
    }
    if (busy) return { ok: false, code: 'busy', message: '正在读取资料库，请稍候。' }
    busy = kind
    try {
      return await operation()
    } catch {
      const failure: LibraryResult = {
        ok: false,
        code: 'read-failed',
        message: '读取失败。请检查文件夹或磁盘是否可用，再重新选择或刷新。'
      }
      return kind === 'search' ? publish(failure) : failure
    } finally {
      busy = null
      if (followUp.length) {
        const waiting = followUp
        followUp = []
        void exclusive('search', operation).then((result) => {
          for (const answer of waiting) answer(result)
        })
      }
    }
  }

  return {
    async current() {
      await initialize()
      return state
    },
    async known() {
      await initialize()
      return lastGood ?? state
    },
    async choose(locale) {
      await initialize()
      return exclusive('choose', async () => {
        const selected = await dependencies.pickDirectory(locale)
        // Cancel preserves the current library or recovery error.
        if (!selected) return state
        const next = await search(selected)
        if (!next.ok || !next.library) return next
        await dependencies.settings.writeRoot(next.library.root)
        root = next.library.root
        return publish(next)
      })
    },
    async refresh() {
      await initialize()
      return exclusive('search', async () => {
        if (!root) return state
        return publish(await search(root))
      })
    }
  }
}
