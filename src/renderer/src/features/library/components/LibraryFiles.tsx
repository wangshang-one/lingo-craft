// Files tree adapted from shadcn/ui sidebar-11 (MIT); see docs/licenses/shadcn-ui.txt.
import { useState } from 'react'
import { ChevronRight, Files, FileText, Headphones } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, useSidebar } from '@/ui/sidebar'
import { useLibraryWorkspace } from '../LibraryWorkspace'
import { useI18n } from '@/i18n'

export function LibraryFiles({
  active,
  onOpen
}: {
  active: string | null
  onOpen(id: string): void
}) {
  const { t } = useI18n()
  const { files } = useLibraryWorkspace()
  const { isMobile, setOpenMobile, state, setOpen } = useSidebar()
  const [expanded, setExpanded] = useState(false)
  const [limit, setLimit] = useState(100)
  return (
    <Collapsible asChild open={expanded} onOpenChange={setExpanded} className="group/files">
      <SidebarMenuItem data-library-navigation>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton
            data-files-navigation
            tooltip={t('files')}
            className="group-has-data-[sidebar=menu-action]/menu-item:pr-2"
            onClick={(event) => {
              if (!isMobile && state === 'collapsed') {
                event.preventDefault()
                setOpen(true)
                setExpanded(true)
              }
            }}
          >
            <Files aria-hidden="true" />
            <span className="truncate">{t('files')}</span>
            <ChevronRight
              className="ml-auto transition-transform duration-200 group-data-[state=open]/files:rotate-90 group-data-[collapsible=icon]:hidden"
              aria-hidden="true"
            />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent forceMount className="data-[state=closed]:hidden">
          <SidebarMenuSub aria-label={t('fileNavigation')}>
            {files.slice(0, limit).map((file) => (
              <SidebarMenuItem key={file.assetId}>
                <SidebarMenuButton
                  data-file-asset={file.assetId}
                  title={file.name}
                  disabled={file.state === 'missing' || file.state === 'other-size'}
                  isActive={active === file.assetId}
                  onClick={() => {
                    onOpen(file.assetId)
                    if (isMobile) setOpenMobile(false)
                  }}
                >
                  {file.kind === 'pdf' ? <FileText /> : <Headphones />}
                  <span>{file.name}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
            {limit < files.length && (
              <SidebarMenuItem>
                <SidebarMenuButton onClick={() => setLimit(limit + 100)}>
                  {t('showMore')}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}
