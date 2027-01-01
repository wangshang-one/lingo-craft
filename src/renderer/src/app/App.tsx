import { DictionaryNavigation } from './DictionaryNavigation'
import { DictionaryPage } from '../features/dictionary'
import type { DictionaryReadingContext, OpenDictionary } from '../../../shared/contracts/dictionary'
import { NotesNavigation } from './NotesNavigation'
import { LibraryNavigation } from './LibraryNavigation'
import { AppShell } from './AppShell'
import { LibraryFiles, LibraryPage, LibraryWorkspace, UnfinishedFiles } from '../features/library'
import { NotesPage } from '../features/notes'
import { ReaderPage } from '../features/reader'
import { WordsPage } from '../features/words'
import {
  SpeakButton,
  SpeakingPractice,
  SpeechSettingsPage,
  ReadingSpeechControls,
  registerReaderAudio
} from '../features/speech'
import { AiSettingsPage, useAiSettingsOperations } from '../features/ai'
import { FolderProvider, FolderPage, useFolder } from '../features/folder'
import { AboutPage, UpdateReady, UpdatesProvider } from '../features/about'
import {
  AssistantProvider,
  AssistantSide,
  AssistantToggle,
  AssistantWindow,
  useAssistant
} from '../features/assistant'
import type { ReaderAnchor } from '../../../shared/contracts/reader'
import { useEffect, useRef, useState } from 'react'
import { useI18n } from '@/i18n'
import { Alert } from '@/ui/alert'
import { Button } from '@/ui/button'
import { SettingsPage, ThemeSettingsPage } from '../features/settings'
import { SettingsNavigation } from './SettingsNavigation'
import {
  LanguageNavigation,
  languages,
  studySections,
  StudyPage,
  type StudyLocation
} from './LanguageNavigation'

// Read-aloud (0088) and speaking practice (0089) are handed to the pages that
// show Japanese words.
const speak = (text: string) => (
  <span className="inline-flex items-center gap-0.5">
    <SpeakButton text={text} />
    <SpeakingPractice text={text} />
  </span>
)
const reviewAudio = (text: string, onPlayed: () => void) => (
  <SpeakButton text={text} onPlayed={onPlayed} />
)

export function App(): React.JSX.Element {
  return (
    <FolderProvider>
      <AssistantProvider>
        <UpdatesProvider>
          <AppContent />
        </UpdatesProvider>
      </AssistantProvider>
    </FolderProvider>
  )
}

function MissingImagesNotice() {
  const { status, busy, run } = useFolder()
  const { t } = useI18n()
  const gone = status?.gone
  if (!gone) return null
  return (
    <Alert data-folder-gone className="sticky top-0 z-10 mx-4 mb-3 shrink-0">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="flex-1 basis-72">
          {gone.recordings
            ? t('folderAudioGone', { count: gone.count, recordings: gone.recordings })
            : t('folderGone', { count: gone.count })}
        </span>
        <Button
          size="sm"
          variant="outline"
          data-folder-noted
          disabled={busy}
          onClick={() => run(() => window.folder.noted(gone.upTo))}
        >
          {t('folderNoted')}
        </Button>
      </div>
    </Alert>
  )
}

function AppContent(): React.JSX.Element {
  const [dictionaryRequest, setDictionaryRequest] = useState<
    (DictionaryReadingContext & { key: string }) | null
  >(null)
  const { status, looking } = useFolder()
  const available = !!status?.library
  const assistant = useAssistant()
  const aiSettingsOperations = useAiSettingsOperations(assistant.settingsActivity)
  const { askAssistant, connectionChanged, exampleCards, noteCards, deleteSaved, shareReaderPage } =
    assistant
  // Keep a failed draft on its page when opening Folder to switch libraries.
  const [keepingNote, setKeepingNote] = useState(false)
  const [noteNavigation, setNoteNavigation] = useState<{ noteId: string; key: string } | null>(null)
  const [active, setActive] = useState<
    | StudyLocation
    | 'settings'
    | 'theme'
    | 'speech'
    | 'ai'
    | 'folder'
    | 'about'
    | 'dictionary'
    | 'notes'
    | null
  >(null)
  // Reading a registered file (0083) opens over the library; leaving returns to it.
  const [reading, setReading] = useState<string | null>(null)
  // Where to open the reader when coming from an excerpt (0086).
  const [startAt, setStartAt] = useState<{
    ref: import('../../../shared/contracts/reader').PlaceRef
    anchor: ReaderAnchor
  } | null>(null)
  const [sourceNavigation, setSourceNavigation] = useState(0)
  const [wordNavigation, setWordNavigation] = useState<{ entryId: string; key: string } | null>(
    null
  )
  const select = (next: typeof active) => {
    setDictionaryRequest(null)
    setNoteNavigation(null)
    setWordNavigation(null)
    setReading(null)
    setActive(next)
  }
  // 0116: the full entry opens on the Dictionary page, looking up the word and
  // keeping where it was met (so a saved word records it).
  const openDictionary: OpenDictionary = (context) => {
    setNoteNavigation(null)
    setWordNavigation(null)
    setReading(null)
    setActive('dictionary')
    setDictionaryRequest({ ...context, key: crypto.randomUUID() })
  }
  const { t } = useI18n()
  const study = active && typeof active === 'object' ? active : null
  const showReader = active === null && reading !== null
  useEffect(() => {
    document.getElementById('library')?.scrollTo(0, 0)
  }, [typeof active === 'string' ? active : null, study?.language, study?.section])
  // The reader starts at the top; leaving it returns to where the list was.
  const listScroll = useRef(0)
  useEffect(() => {
    // Leaving the reader for another page keeps that page's own reset to the top.
    if (reading || active === null)
      document.getElementById('library')?.scrollTo(0, reading ? 0 : listScroll.current)
  }, [reading])
  const openSource: import('../../../shared/contracts/reader').OpenSource = (ref, anchor) => {
    setDictionaryRequest(null)
    setActive(null)
    setStartAt({ ref, anchor })
    setSourceNavigation((value) => value + 1)
    setReading(ref.assetId)
  }
  const openReader = (assetId: string) => {
    setStartAt(null)
    listScroll.current = document.getElementById('library')?.scrollTop ?? 0
    setReading(assetId)
  }
  const languageLabel = languages.find((language) => language.id === study?.language)?.label
  const sectionLabel = studySections.find((section) => section.id === study?.section)?.label
  // Library, Dictionary and Notes are top-level entries: their breadcrumb is the
  // page alone (there is no "my workspace" group any more).
  const location: [string | null, string] =
    active === 'dictionary'
      ? [null, t('dictionaryTitle')]
      : active === 'notes'
        ? [null, t('notesTitle')]
        : active === 'theme'
          ? [t('settings'), t('theme')]
          : active === 'speech'
            ? [t('settings'), t('speechSettings')]
            : active === 'ai'
              ? [t('settings'), t('aiSettings')]
              : active === 'folder'
                ? [t('settings'), t('folderSettings')]
                : active === 'about'
                  ? [t('settings'), t('aboutSettings')]
                  : active === 'settings'
                    ? [t('settings'), t('uiLanguage')]
                    : study
                      ? [t(languageLabel!), t(sectionLabel!)]
                      : [null, t('library')]
  useEffect(() => {
    document.title = `Lingo Craft · ${location[1]}`
  }, [location[1]])
  const assistantLinks = {
    onOpenPdfPage: (assetId: string, page: number, edition?: string) =>
      openSource(
        { assetId, id: assetId, kind: 'excerpt', edition: edition ?? null },
        { kind: 'pdf-page', page }
      ),
    onOpenNote: (noteId: string) => {
      setReading(null)
      setActive('notes')
      setNoteNavigation({ noteId, key: crypto.randomUUID() })
    },
    onOpenWord: (entryId: string) => {
      setReading(null)
      setActive({ language: 'japanese', section: 'vocabulary' })
      setWordNavigation({ entryId, key: crypto.randomUUID() })
    },
    onSettings: () => select('ai'),
    speak: (text: string) => <SpeakButton text={text} />
  }
  return (
    <LibraryWorkspace available={available}>
      <AppShell
        actions={<AssistantToggle />}
        side={assistant.placement === 'side' && <AssistantSide {...assistantLinks} />}
        sideWidth={assistant.layout.sideWidth}
        sideMax={assistant.sideMax}
        onSideWidth={assistant.setSideWidth}
        navigation={
          <>
            <LanguageNavigation active={study} onSelect={select} />
            <LibraryNavigation active={active === null} onSelect={() => select(null)} />
            <DictionaryNavigation
              active={active === 'dictionary'}
              onSelect={() => select('dictionary')}
            />
            <NotesNavigation active={active === 'notes'} onSelect={() => select('notes')} />
            <LibraryFiles
              active={reading}
              onOpen={(id) => {
                select(null)
                openReader(id)
              }}
            />
            <SettingsNavigation
              active={
                active === 'settings'
                  ? 'language'
                  : active === 'theme' ||
                      active === 'speech' ||
                      active === 'ai' ||
                      active === 'folder' ||
                      active === 'about'
                    ? active
                    : null
              }
              onSelect={(section) => select(section === 'language' ? 'settings' : section)}
            />
          </>
        }
        footer={<UpdateReady />}
        location={location}
        fill={showReader}
      >
        <div className={showReader ? 'flex h-full flex-col overflow-auto' : 'contents'}>
          <MissingImagesNotice />
          {looking &&
            active !== 'folder' &&
            (available ||
              (active !== null && active !== 'notes' && study?.section !== 'vocabulary')) && (
              <p role="status" className="px-6 py-2 text-sm">
                {t('folderLooking')}
              </p>
            )}
          <div hidden={active !== null || showReader}>
            {(available || status?.root) && (
              <LibraryPage onOpen={available ? openReader : undefined} />
            )}
          </div>
          {showReader && (
            <ReaderPage
              registerAudio={registerReaderAudio}
              readingSpeech={(target) => (
                <ReadingSpeechControls {...target} onOpenSource={openSource} />
              )}
              key={`${reading}:${sourceNavigation}:${JSON.stringify(startAt)}`}
              assetId={reading}
              startAt={startAt}
              onBack={() => {
                setReading(null)
                setDictionaryRequest(null)
              }}
              openDictionary={openDictionary}
              askAssistant={askAssistant}
              shareReaderPage={shareReaderPage}
            />
          )}
        </div>
        {active === 'dictionary' && (
          <DictionaryPage
            key={dictionaryRequest?.key ?? 'dictionary'}
            request={dictionaryRequest}
            speak={speak}
            askAssistant={askAssistant}
            onOpenSource={openSource}
          />
        )}
        {!available &&
          (active === null || active === 'notes' || study?.section === 'vocabulary') && (
            <FolderPage first />
          )}
        {available && (active === 'notes' || keepingNote) && (
          <div className="min-w-0" hidden={active !== 'notes'}>
            <NotesPage
              visible={active === 'notes'}
              keepMounted={setKeepingNote}
              initialNoteId={noteNavigation?.noteId}
              navigationKey={noteNavigation?.key}
              revision={noteCards.revision}
              onCommitted={noteCards.changed}
              onEditing={noteCards.setEditing}
              onOpenSource={openSource}
            />
          </div>
        )}
        {study?.section === 'vocabulary' && !available ? null : study?.language === 'japanese' &&
          study.section === 'vocabulary' ? (
          <WordsPage
            key={wordNavigation?.key ?? 'words'}
            initialEntryId={wordNavigation?.entryId}
            examplesRevision={exampleCards.revision}
            onExamplesChanged={exampleCards.changed}
            onOpenSource={openSource}
            speak={speak}
            reviewAudio={reviewAudio}
            askAssistant={askAssistant}
          />
        ) : (
          study && <StudyPage location={study} />
        )}
        {active === 'settings' && <SettingsPage />}
        {active === 'theme' && <ThemeSettingsPage />}
        {active === 'speech' && <SpeechSettingsPage available={available} />}
        {active === 'ai' && (
          <AiSettingsPage
            operations={aiSettingsOperations}
            onChanged={connectionChanged}
            onOpenConnectionPicker={assistant.openConnectionPicker}
            currentChatId={assistant.currentChatId}
            onOpenHistory={assistant.openHistory}
            deleteHistory={deleteSaved}
            modelRevision={assistant.modelRevision}
            answering={assistant.state.active !== null}
            onStopAnswer={assistant.stop}
          />
        )}
        {active === 'folder' && (
          <FolderPage>
            <UnfinishedFiles />
          </FolderPage>
        )}
        {active === 'about' && <AboutPage />}
      </AppShell>
      <AssistantWindow {...assistantLinks} />
    </LibraryWorkspace>
  )
}
