import type { LibraryApi } from '../../shared/contracts/library'
import type { PreferencesApi } from '../../shared/contracts/preferences'
import type { NotesApi } from '../../shared/contracts/notes'
import type { ResourcesApi } from '../../shared/contracts/resources'
import type { ReaderApi } from '../../shared/contracts/reader'
import type { DictionaryApi } from '../../shared/contracts/dictionary'
import type { WordsApi } from '../../shared/contracts/words'
import type { ReviewApi } from '../../shared/contracts/review'
import type { SettingsApi } from '../../shared/contracts/settings'
import type { SpeechApi } from '../../shared/contracts/speech'
import type { SpeechSpaceApi } from '../../shared/contracts/speech-space'
import type { AiApi } from '../../shared/contracts/ai'
import type { ChatsApi } from '../../shared/contracts/chats'
import type { FolderApi } from '../../shared/contracts/folder'
import type { UpdatesApi } from '../../shared/contracts/updates'
declare global {
  interface Window {
    attachments: AttachmentsApi
    library: LibraryApi
    preferences: PreferencesApi
    notes: NotesApi
    resources: ResourcesApi
    reader: ReaderApi
    dictionary: DictionaryApi
    words: WordsApi
    review: ReviewApi
    readonly settings: SettingsApi
    speech: SpeechApi
    speechSpace: SpeechSpaceApi
    chats: ChatsApi
    folder: FolderApi
    updates: UpdatesApi
    ai: AiApi
  }
}
import type { AttachmentsApi } from '../../shared/contracts/attachments'
