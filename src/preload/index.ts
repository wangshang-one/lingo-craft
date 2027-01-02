import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { libraryChannels, type LibraryApi } from '../shared/contracts/library'
import { preferencesChannel, type PreferencesApi } from '../shared/contracts/preferences'
import { notesChannels, type NotesApi } from '../shared/contracts/notes'
import { resourcesChannels, type ResourcesApi } from '../shared/contracts/resources'
import { readerChannels, type ReaderApi } from '../shared/contracts/reader'
import { dictionaryChannels, type DictionaryApi } from '../shared/contracts/dictionary'
import { wordsChannels, type WordsApi } from '../shared/contracts/words'
import { reviewChannels, type ReviewApi } from '../shared/contracts/review'
import { speechChannels, type SpeechApi } from '../shared/contracts/speech'
import { speechSpaceChannels, type SpeechSpaceApi } from '../shared/contracts/speech-space'
import { chatChannels, type ChatsApi } from '../shared/contracts/chats'
import {
  aiChannels,
  type AiApi,
  type AiAttachResult,
  type AiChosenFile,
  type AiChatEvent
} from '../shared/contracts/ai'

const api: LibraryApi = {
  current: () => ipcRenderer.invoke(libraryChannels.current)
}
contextBridge.exposeInMainWorld('library', api)
const preferences: PreferencesApi = {
  systemLanguages: () => ipcRenderer.invoke(preferencesChannel)
}
contextBridge.exposeInMainWorld('preferences', preferences)
const notes: NotesApi = {
  browse: (o) => ipcRenderer.invoke(notesChannels.browse, o),
  details: (id) => ipcRenderer.invoke(notesChannels.details, id),
  life: (r) => ipcRenderer.invoke(notesChannels.life, r),
  lifeOutcome: (requestId) => ipcRenderer.invoke(notesChannels.lifeOutcome, requestId),
  purge: (r) => ipcRenderer.invoke(notesChannels.purge, r),
  seen: (id) => ipcRenderer.invoke(notesChannels.seen, id),
  status: () => ipcRenderer.invoke(notesChannels.status),
  list: (query) => ipcRenderer.invoke(notesChannels.list, query),
  editing: (sessionId, noteId) => ipcRenderer.invoke(notesChannels.editing, sessionId, noteId),
  read: (noteId, revision) =>
    revision === undefined
      ? ipcRenderer.invoke(notesChannels.read, noteId)
      : ipcRenderer.invoke(notesChannels.read, noteId, revision),
  save: (request) => ipcRenderer.invoke(notesChannels.save, request),
  reconcile: (request) => ipcRenderer.invoke(notesChannels.reconcile, request),
  requestOutcome: (useCase, requestId) =>
    ipcRenderer.invoke(notesChannels.requestOutcome, useCase, requestId)
}
contextBridge.exposeInMainWorld('notes', notes)
const attachments: AttachmentsApi = {
  prepare: (id, bytes) => ipcRenderer.invoke(attachmentChannels.prepare, id, bytes),
  adopt: (id) => ipcRenderer.invoke(attachmentChannels.adopt, id),
  cancel: (id) => ipcRenderer.invoke(attachmentChannels.cancel, id)
}
contextBridge.exposeInMainWorld('attachments', attachments)
const resources: ResourcesApi = {
  pick: (what) => ipcRenderer.invoke(resourcesChannels.pick, what),
  drop: (files) =>
    ipcRenderer.invoke(
      resourcesChannels.drop,
      files.flatMap((file) => {
        try {
          return webUtils.getPathForFile(file) || []
        } catch {
          return []
        }
      })
    ),
  begin: (id, picked) => ipcRenderer.invoke(resourcesChannels.begin, id, picked),
  keep: (copy) => ipcRenderer.invoke(resourcesChannels.keep, copy),
  cancel: () => ipcRenderer.invoke(resourcesChannels.cancel),
  state: () => ipcRenderer.invoke(resourcesChannels.state),
  onState: (listener) => listen(resourcesChannels.changed, listener),
  closeEnd: () => ipcRenderer.invoke(resourcesChannels.closeEnd)
}
contextBridge.exposeInMainWorld('resources', resources)
const reader: ReaderApi = {
  open: (assetId) => ipcRenderer.invoke(readerChannels.open, assetId),
  place: (ref) => ipcRenderer.invoke(readerChannels.place, ref),
  savePosition: (resourceId, position, edition) =>
    ipcRenderer.invoke(readerChannels.savePosition, resourceId, position, edition)
}
contextBridge.exposeInMainWorld('reader', reader)
const dictionary: DictionaryApi = {
  analyze: (text) => ipcRenderer.invoke(dictionaryChannels.analyze, text),
  status: () => ipcRenderer.invoke(dictionaryChannels.status),
  install: () => ipcRenderer.invoke(dictionaryChannels.install),
  lookup: (query) => ipcRenderer.invoke(dictionaryChannels.lookup, query),
  imported: () => ipcRenderer.invoke(dictionaryChannels.imported),
  proposeImport: () => ipcRenderer.invoke(dictionaryChannels.proposeImport),
  confirmImport: (token, include) =>
    ipcRenderer.invoke(dictionaryChannels.confirmImport, token, include),
  change: (request) => ipcRenderer.invoke(dictionaryChannels.change, request),
  purge: (id) => ipcRenderer.invoke(dictionaryChannels.purge, id),
  style: (id) => ipcRenderer.invoke(dictionaryChannels.style, id),
  styleVersion: (id, revision) => ipcRenderer.invoke(dictionaryChannels.styleVersion, id, revision),
  saveStyle: (id, style, expectedRevision) =>
    ipcRenderer.invoke(dictionaryChannels.saveStyle, id, style, expectedRevision),
  previewEntry: (id, word) => ipcRenderer.invoke(dictionaryChannels.previewEntry, id, word),
  importCss: () => ipcRenderer.invoke(dictionaryChannels.importCss)
}
contextBridge.exposeInMainWorld('dictionary', dictionary)
const words: WordsApi = {
  exampleTarget: (target) => ipcRenderer.invoke(wordsChannels.exampleTarget, target),
  saveExamples: (request) => ipcRenderer.invoke(wordsChannels.saveExamples, request),
  deleteExample: (id) => ipcRenderer.invoke(wordsChannels.deleteExample, id),
  requestOutcome: (lookup) => ipcRenderer.invoke(wordsChannels.requestOutcome, lookup),
  list: (query) => ipcRenderer.invoke(wordsChannels.list, query),
  save: (request) => ipcRenderer.invoke(wordsChannels.save, request),
  unsave: (entryId) => ipcRenderer.invoke(wordsChannels.unsave, entryId),
  restore: (entryId) => ipcRenderer.invoke(wordsChannels.restore, entryId),
  detail: (entryId) => ipcRenderer.invoke(wordsChannels.detail, entryId),
  saveExcerpt: (requestId, excerpt) =>
    ipcRenderer.invoke(wordsChannels.saveExcerpt, requestId, excerpt),
  excerpts: () => ipcRenderer.invoke(wordsChannels.excerpts),
  savedSources: (sourceIds) => ipcRenderer.invoke(wordsChannels.savedSources, sourceIds)
}
contextBridge.exposeInMainWorld('words', words)
const review: ReviewApi = {
  queue: (options) => ipcRenderer.invoke(reviewChannels.queue, options),
  begin: () => ipcRenderer.invoke(reviewChannels.begin),
  end: (id) => ipcRenderer.invoke(reviewChannels.end, id),
  submit: (input) => ipcRenderer.invoke(reviewChannels.submit, input),
  undo: (id, requestId) => ipcRenderer.invoke(reviewChannels.undo, id, requestId),
  settings: (limit) => ipcRenderer.invoke(reviewChannels.settings, limit),
  stats: (kind) => ipcRenderer.invoke(reviewChannels.stats, kind),
  answer: (requestId, entryId, rating) =>
    ipcRenderer.invoke(reviewChannels.answer, requestId, entryId, rating)
}
contextBridge.exposeInMainWorld('review', review)
const speech: SpeechApi = {
  status: () => ipcRenderer.invoke(speechChannels.status),
  saveCredentials: (provider, credentials) =>
    ipcRenderer.invoke(speechChannels.saveCredentials, provider, credentials),
  clearCredentials: (provider) => ipcRenderer.invoke(speechChannels.clearCredentials, provider),
  test: (provider, language) => ipcRenderer.invoke(speechChannels.test, provider, language),
  speak: (request) => ipcRenderer.invoke(speechChannels.speak, request),
  armMicrophone: () => ipcRenderer.invoke(speechChannels.armMicrophone),
  onSaved(listener) {
    const saved = (_: unknown, id: string) => listener(id)
    ipcRenderer.on(speechChannels.saved, saved)
    return () => {
      ipcRenderer.removeListener(speechChannels.saved, saved)
    }
  },
  assess: (request) => ipcRenderer.invoke(speechChannels.assess, request),
  retryAssessment: (attemptId) => ipcRenderer.invoke(speechChannels.retryAssessment, attemptId),
  attempts: (text, language) => ipcRenderer.invoke(speechChannels.attempts, text, language)
}
contextBridge.exposeInMainWorld('speech', speech)
const speechSpace: SpeechSpaceApi = {
  list: (after) => ipcRenderer.invoke(speechSpaceChannels.list, after),
  keep: (id, kept, change) => ipcRenderer.invoke(speechSpaceChannels.keep, id, kept, change),
  remove: (id, confirmation) => ipcRenderer.invoke(speechSpaceChannels.remove, id, confirmation)
}
contextBridge.exposeInMainWorld('speechSpace', speechSpace)
// 0110: saved assistant conversations (this computer only).
const chats: ChatsApi = {
  list: () => ipcRenderer.invoke(chatChannels.list),
  open: (id) => ipcRenderer.invoke(chatChannels.open, id),
  save: (chat) => ipcRenderer.invoke(chatChannels.save, chat),
  remove: (id) => ipcRenderer.invoke(chatChannels.remove, id),
  clear: (ids) => ipcRenderer.invoke(chatChannels.clear, ids),
  settings: () => ipcRenderer.invoke(chatChannels.settings),
  previewRetention: (retention) => ipcRenderer.invoke(chatChannels.previewRetention, retention),
  setRetention: (retention, ids) => ipcRenderer.invoke(chatChannels.setRetention, retention, ids)
}
contextBridge.exposeInMainWorld('chats', chats)
const ai: AiApi = {
  chatStart: (request) => ipcRenderer.invoke(aiChannels.chatStart, request),
  readerPageResponse: (turnId, requestId, page) =>
    ipcRenderer.invoke(aiChannels.readerPageResponse, turnId, requestId, page),
  proposalResponse: (turnId, proposalId, status) =>
    ipcRenderer.invoke(aiChannels.proposalResponse, turnId, proposalId, status),
  chatCancel: (turnId) => ipcRenderer.invoke(aiChannels.chatCancel, turnId),
  attachPick: async (onFile) => {
    if (!onFile) return ipcRenderer.invoke(aiChannels.attachPick)
    const batch = crypto.randomUUID()
    let remove: () => void
    return new Promise<AiAttachResult>((resolve, reject) => {
      // The invoke reply can overtake frame.send. Count messages in either order.
      let received = 0
      let expected: number | undefined
      const complete = () => {
        if (received === expected) resolve({ ok: true, added: [], rejected: [] })
      }
      const receive = (_event: Electron.IpcRendererEvent, key: string, file: AiChosenFile) => {
        if (key !== batch) return
        try {
          onFile(file)
        } catch (error) {
          reject(error)
          return
        }
        received++
        complete()
      }
      const cancel = () => resolve({ ok: false, code: 'failed' })
      remove = () => {
        ipcRenderer.off(aiChannels.attachPick, receive)
        window.removeEventListener('unload', cancel)
      }
      ipcRenderer.on(aiChannels.attachPick, receive)
      window.addEventListener('unload', cancel)
      ipcRenderer.invoke(aiChannels.attachPick, batch).then((reply: AiAttachResult | number) => {
        if (typeof reply !== 'number') return resolve(reply)
        expected = reply
        complete()
      }, reject)
    }).finally(() => remove())
  },
  attachAdd: (name, bytes) => ipcRenderer.invoke(aiChannels.attachAdd, name, bytes),
  attachTake: (ids) => ipcRenderer.invoke(aiChannels.attachTake, ids),
  attachRelease: (ids) => ipcRenderer.invoke(aiChannels.attachRelease, ids),
  onChatEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, message: AiChatEvent) => listener(message)
    ipcRenderer.on(aiChannels.chatEvent, receive)
    const remove = () => {
      ipcRenderer.removeListener(aiChannels.chatEvent, receive)
      window.removeEventListener('unload', remove)
    }
    window.addEventListener('unload', remove, { once: true })
    return remove
  },
  status: () => ipcRenderer.invoke(aiChannels.status),
  signIn: (options) => ipcRenderer.invoke(aiChannels.signIn, options ?? null),
  cancelSignIn: () => ipcRenderer.invoke(aiChannels.cancelSignIn),
  signOut: (id) => ipcRenderer.invoke(aiChannels.signOut, id),
  selectChatgpt: (id) => ipcRenderer.invoke(aiChannels.selectChatgpt, id),
  setChatgptEnabled: (id, enabled) => ipcRenderer.invoke(aiChannels.setChatgptEnabled, id, enabled),
  forgetChatgpt: (id) => ipcRenderer.invoke(aiChannels.forgetChatgpt, id),
  setMode: (mode) => ipcRenderer.invoke(aiChannels.setMode, mode),
  saveKey: (provider, key) => ipcRenderer.invoke(aiChannels.saveKey, provider, key),
  clearKey: (provider) => ipcRenderer.invoke(aiChannels.clearKey, provider),
  useProvider: (provider) => ipcRenderer.invoke(aiChannels.useProvider, provider),
  setApiEnabled: (provider, enabled) =>
    ipcRenderer.invoke(aiChannels.setApiEnabled, provider, enabled),
  models: (target, id) => ipcRenderer.invoke(aiChannels.models, target, id),
  setModel: (target, model, effort, id) =>
    ipcRenderer.invoke(aiChannels.setModel, target, model, effort, id),
  test: (target) => ipcRenderer.invoke(aiChannels.test, target),
  openSource: (url) => ipcRenderer.invoke(aiChannels.openSource, url),
  saveReplyFile: (name, content) => ipcRenderer.invoke(aiChannels.saveReplyFile, name, content),
  setAutoApply: (on) => ipcRenderer.invoke(aiChannels.setAutoApply, on)
}
contextBridge.exposeInMainWorld('ai', ai)
import { attachmentChannels, type AttachmentsApi } from '../shared/contracts/attachments'
import { settingsChannels, type SettingsApi } from '../shared/contracts/settings'

import type { FolderApi } from '../shared/contracts/folder'
function listen<T>(channel: string, listener: (value: T) => void) {
  const receive = (_event: Electron.IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, receive)
  return () => {
    ipcRenderer.off(channel, receive)
  }
}
const settings: SettingsApi = {
  all: () => ipcRenderer.invoke(settingsChannels.all),
  set: (key, value) => ipcRenderer.invoke(settingsChannels.set, key, value),
  onChanged: (listener) => listen(settingsChannels.changed, listener)
}
contextBridge.exposeInMainWorld('settings', settings)

const folder: FolderApi = {
  language: (locale) => ipcRenderer.invoke('folder:language', locale),
  status: () => ipcRenderer.invoke('folder:status'),
  noted: (upTo) => ipcRenderer.invoke('folder:noted', upTo),
  look: (waiting, find) => ipcRenderer.invoke('folder:look', waiting, find),
  cancel: () => ipcRenderer.invoke('folder:cancel'),
  lookMove: () => ipcRenderer.invoke('folder:look-move'),
  move: (offer, synced) => ipcRenderer.invoke('folder:move', offer, synced),
  moveAnswer: (answer) => ipcRenderer.invoke('folder:move-answer', answer),
  choose: (offer, answer, lose) => ipcRenderer.invoke('folder:choose', offer, answer, lose),
  release: (report) => ipcRenderer.invoke('folder:release', report),
  putBack: () => ipcRenderer.invoke('folder:putBack'),
  request: (moment) => ipcRenderer.invoke('folder:request', moment),
  onChanged: (listener) => listen('folder:changed', listener),
  onChooseRequested: (listener) => listen('folder:choose-requested', listener),
  onPicked: (listener) => listen('folder:picked', listener),
  onSave: (listener) => listen('folder:save', listener),
  saved: (id, ok) => ipcRenderer.invoke('folder:saved', id, ok),
  onResume: (listener) => listen('folder:resume', listener),
  onDrive: (listener) => listen('folder:drive', listener),
  onDriveWaiting: (listener) => listen('folder:drive-waiting', listener),
  closeNow: () => ipcRenderer.invoke('folder:close-now')
}
contextBridge.exposeInMainWorld('folder', folder)

import { updatesChannels, type UpdatesApi } from '../shared/contracts/updates'
const updates: UpdatesApi = {
  state: () => ipcRenderer.invoke(updatesChannels.state),
  look: () => ipcRenderer.invoke(updatesChannels.look),
  restart: () => ipcRenderer.invoke(updatesChannels.restart),
  onReady: (listener) => listen(updatesChannels.ready, () => listener()),
  open: (what) => ipcRenderer.invoke(updatesChannels.open, what)
}
contextBridge.exposeInMainWorld('updates', updates)
