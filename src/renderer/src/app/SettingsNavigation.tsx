import { useState } from 'react'
import { ChevronRight, Settings } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import {
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar
} from '@/ui/sidebar'
import { UpdateDot, useUpdateWords } from '../features/about'

export function SettingsNavigation({
  active,
  onSelect
}: {
  active: 'language' | 'theme' | 'speech' | 'ai' | 'folder' | 'about' | null
  onSelect(section: 'language' | 'theme' | 'speech' | 'ai' | 'folder' | 'about'): void
}): React.JSX.Element {
  const { t } = useI18n()
  const { isMobile, setOpenMobile, state, setOpen } = useSidebar()
  const [unfolded, setUnfolded] = useState(true)
  const update = useUpdateWords()
  const narrow = state === 'collapsed' && !isMobile
  // The dot is on About, or here while that entry is not seen.
  const here = narrow || !unfolded
  return (
    <Collapsible asChild open={unfolded} onOpenChange={setUnfolded} className="group/collapsible">
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton
            tooltip={update ? `${t('settings')} · ${update}` : t('settings')}
            title={here && !narrow && update ? update : undefined}
            isActive={active !== null}
            data-settings-navigation
            className="relative"
            onClick={(event) => {
              if (narrow) {
                event.preventDefault()
                setOpen(true)
              }
            }}
          >
            <Settings aria-hidden="true" />
            <span>{t('settings')}</span>
            {here && <UpdateDot className={narrow ? 'absolute top-1 right-1' : undefined} />}
            <ChevronRight
              className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90 group-data-[collapsible=icon]:hidden"
              aria-hidden="true"
            />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub>
            <SidebarMenuSubItem>
              <SidebarMenuSubButton asChild isActive={active === 'language'}>
                <button
                  data-settings-language
                  type="button"
                  aria-current={active === 'language' ? 'page' : undefined}
                  onClick={() => {
                    onSelect('language')
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  <span>{t('uiLanguage')}</span>
                </button>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
            <SidebarMenuSubItem>
              <SidebarMenuSubButton asChild isActive={active === 'theme'}>
                <button
                  data-settings-theme
                  type="button"
                  aria-current={active === 'theme' ? 'page' : undefined}
                  onClick={() => {
                    onSelect('theme')
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  <span>{t('theme')}</span>
                </button>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
            <SidebarMenuSubItem>
              <SidebarMenuSubButton asChild isActive={active === 'speech'}>
                <button
                  data-settings-speech
                  type="button"
                  aria-current={active === 'speech' ? 'page' : undefined}
                  onClick={() => {
                    onSelect('speech')
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  <span>{t('speechSettings')}</span>
                </button>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
            <SidebarMenuSubItem>
              <SidebarMenuSubButton asChild isActive={active === 'ai'}>
                <button
                  data-settings-ai
                  type="button"
                  aria-current={active === 'ai' ? 'page' : undefined}
                  onClick={() => {
                    onSelect('ai')
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  <span>{t('aiSettings')}</span>
                </button>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
            <SidebarMenuSubItem>
              <SidebarMenuSubButton asChild isActive={active === 'folder'}>
                <button
                  data-settings-folder
                  type="button"
                  aria-current={active === 'folder' ? 'page' : undefined}
                  onClick={() => {
                    onSelect('folder')
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  <span>{t('folderSettings')}</span>
                </button>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
            <SidebarMenuSubItem>
              <SidebarMenuSubButton asChild isActive={active === 'about'}>
                <button
                  data-settings-about
                  type="button"
                  title={update ?? undefined}
                  aria-current={active === 'about' ? 'page' : undefined}
                  onClick={() => {
                    onSelect('about')
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  <span>{t('aboutSettings')}</span>
                  <UpdateDot />
                </button>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}
