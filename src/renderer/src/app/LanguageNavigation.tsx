import { BookOpen, ChevronRight, LibraryBig, NotebookText } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { useI18n } from '@/i18n'
import { Card } from '@/ui/card'
import { EmptyState, Page, PageHeader } from '@/ui/page'
import {
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar
} from '@/ui/sidebar'

// A language is shown by a letter of its own script, the size of an icon.
function scriptIcon(letter: string, lang: string) {
  return function ScriptIcon(props: { 'aria-hidden'?: boolean | 'true' }): React.JSX.Element {
    return (
      <span
        {...props}
        lang={lang}
        className="flex size-4 shrink-0 items-center justify-center text-[15px] leading-none font-semibold"
        data-language-icon={lang}
      >
        {letter}
      </span>
    )
  }
}

export const languages = [
  { id: 'japanese', label: 'japanese', icon: scriptIcon('あ', 'ja') },
  { id: 'english', label: 'english', icon: scriptIcon('A', 'en') }
] as const

export const studySections = [
  {
    id: 'courses',
    label: 'courses',
    icon: BookOpen,
    description: 'coursesDescription'
  },
  {
    id: 'vocabulary',
    label: 'vocabulary',
    icon: LibraryBig,
    description: 'vocabularyDescription'
  },
  {
    id: 'grammar',
    label: 'grammar',
    icon: NotebookText,
    description: 'grammarDescription'
  }
] as const

export interface StudyLocation {
  language: (typeof languages)[number]['id']
  section: (typeof studySections)[number]['id']
}

export function LanguageNavigation({
  active,
  onSelect
}: {
  active: StudyLocation | null
  onSelect(location: StudyLocation): void
}): React.JSX.Element {
  const { isMobile, setOpenMobile, state, setOpen } = useSidebar()
  const { t } = useI18n()
  return (
    <>
      {languages.map((language) => (
        <Collapsible key={language.id} asChild defaultOpen className="group/collapsible">
          <SidebarMenuItem>
            <CollapsibleTrigger asChild>
              <SidebarMenuButton
                tooltip={t(language.label)}
                data-language={language.id}
                isActive={active?.language === language.id}
                onClick={(event) => {
                  if (!isMobile && state === 'collapsed') {
                    event.preventDefault()
                    setOpen(true)
                  }
                }}
              >
                <language.icon aria-hidden="true" />
                <span>{t(language.label)}</span>
                <ChevronRight
                  className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90 group-data-[collapsible=icon]:hidden"
                  aria-hidden="true"
                />
              </SidebarMenuButton>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <SidebarMenuSub>
                {studySections.map((section) => (
                  <SidebarMenuSubItem key={section.id}>
                    <SidebarMenuSubButton
                      asChild
                      isActive={active?.language === language.id && active.section === section.id}
                    >
                      <button
                        type="button"
                        data-study-page={`${language.id}/${section.id}`}
                        aria-current={
                          active?.language === language.id && active.section === section.id
                            ? 'page'
                            : undefined
                        }
                        onClick={() => {
                          onSelect({ language: language.id, section: section.id })
                          if (isMobile) setOpenMobile(false)
                        }}
                      >
                        <span>{t(section.label)}</span>
                      </button>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ))}
              </SidebarMenuSub>
            </CollapsibleContent>
          </SidebarMenuItem>
        </Collapsible>
      ))}
    </>
  )
}

export function StudyPage({ location }: { location: StudyLocation }): React.JSX.Element {
  const { t } = useI18n()
  const language = languages.find((item) => item.id === location.language)!
  const section = studySections.find((item) => item.id === location.section)!
  return (
    <Page aria-labelledby="study-heading" data-study-content={`${language.id}/${section.id}`}>
      <PageHeader
        headingId="study-heading"
        title={`${t(language.label)} · ${t(section.label)}`}
        icon={<section.icon aria-hidden="true" />}
      />
      <Card className="py-0">
        <EmptyState
          icon={<section.icon aria-hidden="true" />}
          title={t('studySpace', { section: t(section.label) })}
          hint={t('studyPending')}
        >
          {t(section.description)}
        </EmptyState>
      </Card>
    </Page>
  )
}
