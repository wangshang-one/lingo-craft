import { ipcMain } from 'electron'
import { chatChannels } from '../../src/shared/contracts/chats'
import { wordsChannels } from '../../src/shared/contracts/words'
import { notesChannels } from '../../src/shared/contracts/notes'
import { dictionaryChannels } from '../../src/shared/contracts/dictionary'

export const deletionProbe = {
  pending: null as Promise<void> | null,
  requests: [] as string[],
  fault: 'none' as 'none' | 'refuse' | 'reject'
}

// Deletion faults stop before the write. The save probes below simulate losing a reply.
// Saves still run sender checks, the use case, transaction and receipt.
export function installExampleIpcProbe() {
  const original = ipcMain.handle.bind(ipcMain)
  const control = {
    delayMs: 0,
    loseNextReply: false,
    requests: [] as string[],
    notes: { delayMs: 0, loseNextReply: false, requests: [] as string[] },
    // importedNext: the next lookup also reports a hit in an imported dictionary
    // with this title (0116: the reader's inline lookup mentions it).
    dictionary: { slowNextMs: 0, requests: [] as string[], importedNext: null as string | null }
  }
  ipcMain.handle = (channel, listener) => {
    if (
      channel === wordsChannels.deleteExample ||
      channel === chatChannels.remove ||
      channel === chatChannels.clear
    ) {
      return original(channel, async (event, ...args) => {
        deletionProbe.requests.push(channel)
        await deletionProbe.pending
        if (deletionProbe.fault === 'reject') throw new Error('Deletion unavailable')
        if (deletionProbe.fault === 'refuse') return { ok: false, code: 'failed' }
        return listener(event, ...args)
      })
    }
    return original(
      channel,
      channel === dictionaryChannels.lookup
        ? async (event, ...args) => {
            control.dictionary.requests.push(String(args[0]))
            const delay = control.dictionary.slowNextMs
            control.dictionary.slowNextMs = 0
            if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
            const title = control.dictionary.importedNext
            control.dictionary.importedNext = null
            const result = await listener(event, ...args)
            return title && result?.ok
              ? {
                  ...result,
                  dictionaries: [
                    ...result.dictionaries,
                    { id: 'probe', title, entries: [{ probe: true }], styles: [], style: null }
                  ]
                }
              : result
          }
        : channel !== wordsChannels.saveExamples && channel !== notesChannels.save
          ? listener
          : async (event, ...args) => {
              const fault = channel === notesChannels.save ? control.notes : control
              fault.requests.push(JSON.stringify(args[0]))
              if (fault.delayMs) await new Promise((resolve) => setTimeout(resolve, fault.delayMs))
              const result = await listener(event, ...args)
              if (fault.loseNextReply) {
                fault.loseNextReply = false
                return channel === notesChannels.save
                  ? { kind: 'unresolved', reason: 'connection' }
                  : { ok: false, code: 'failed' }
              }
              return result
            }
    )
  }
  return {
    control,
    restore: () => {
      ipcMain.handle = original
    }
  }
}
