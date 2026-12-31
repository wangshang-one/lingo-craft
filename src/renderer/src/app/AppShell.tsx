// Layout adapted from shadcn/ui sidebar-07 (MIT); see docs/licenses/shadcn-ui.txt.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PanelImperativeHandle } from 'react-resizable-panels'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator
} from '@/ui/breadcrumb'
import { ControlTooltip } from '@/ui/tooltip'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/ui/resizable'
import { Separator } from '@/ui/separator'
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger
} from '@/ui/sidebar'
import { useI18n } from '@/i18n'

export function AppShell({
  children,
  navigation,
  footer,
  location,
  fill = false,
  actions,
  side,
  sideWidth,
  sideMax,
  onSideWidth
}: {
  children: ReactNode
  navigation: ReactNode
  // The foot of the sidebar, a SidebarFooter or nothing.
  footer?: ReactNode
  // [group, page]; null group for a top-level page.
  location: [string | null, string]
  // A page that manages its own scrolling (the reader) fills the content area.
  fill?: boolean
  // Buttons at the right end of the top bar.
  actions?: ReactNode
  // 0116: the right panel (the assistant), shown while it is given; its width in
  // pixels is dragged with the handle and reported when the drag ends.
  side?: ReactNode
  sideWidth: number
  // Spec D9: the widest the right panel may be in this window.
  sideMax: number
  onSideWidth(width: number): void
}): React.JSX.Element {
  const { t } = useI18n()
  const sidePanel = useRef<PanelImperativeHandle | null>(null)
  // The page keeps its 360 px beside the left sidebar too: the panel never asks
  // for more than the area beside it allows, so the limits always fit together.
  const group = useRef<HTMLDivElement | null>(null)
  const [groupWidth, setGroupWidth] = useState<number | null>(null)
  useEffect(() => {
    const element = group.current
    if (!element) return
    const observer = new ResizeObserver((entries) =>
      setGroupWidth(Math.round(entries[0].contentRect.width))
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const room = groupWidth === null ? sideMax : Math.max(0, Math.min(sideMax, groupWidth - 361))
  return (
    <SidebarProvider className="h-svh min-h-0 overflow-hidden">
      <Sidebar collapsible="icon" aria-label={t('mainNavigation')}>
        <SidebarHeader>
          <div className="flex h-12 items-center gap-2 overflow-hidden px-2 text-sm group-data-[collapsible=icon]:h-8 group-data-[collapsible=icon]:px-0">
            {/* The mark: the kana "あ" in the theme's main colors (light on
                dark, dark on light), like the main buttons. */}
            <div
              className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
              data-app-mark
            >
              <span className="text-lg leading-none font-bold" lang="ja" aria-hidden="true">
                あ
              </span>
            </div>
            <div className="truncate group-data-[collapsible=icon]:hidden">
              <div className="font-semibold">Lingo Craft</div>
            </div>
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <nav aria-label={t('mainNavigation')}>
              <SidebarMenu>{navigation}</SidebarMenu>
            </nav>
          </SidebarGroup>
        </SidebarContent>
        {footer}
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        {/* 0116: the right panel is a column of its own, from the top of the
            window to the bottom; the top bar belongs to the page beside it. */}
        <ResizablePanelGroup
          elementRef={group}
          orientation="horizontal"
          className="min-h-0 flex-1"
          // The panel width is remembered when the user lets go of the handle.
          onLayoutChanged={(_layout, meta) => {
            const size = sidePanel.current?.getSize()
            if (side && size && meta.isUserInteraction) onSideWidth(size.inPixels)
          }}
        >
          <ResizablePanel id="library-content" minSize={360}>
            <div className="flex h-full min-w-0 flex-col">
              <header className="flex h-16 shrink-0 items-center gap-2 px-4 transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12">
                <ControlTooltip label={t('navigationShortcut')}>
                  <SidebarTrigger className="-ml-1" />
                </ControlTooltip>
                <Separator
                  orientation="vertical"
                  className="mr-2 data-[orientation=vertical]:h-4"
                />
                <Breadcrumb aria-label={t('currentLocation')} className="min-w-0">
                  <BreadcrumbList>
                    {location[0] && (
                      <>
                        <BreadcrumbItem className="hidden sm:inline-flex">
                          <span className="truncate">{location[0]}</span>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator className="hidden sm:block" />
                      </>
                    )}
                    <BreadcrumbItem>
                      <BreadcrumbPage>{location[1]}</BreadcrumbPage>
                    </BreadcrumbItem>
                  </BreadcrumbList>
                </Breadcrumb>
                <div className="ml-auto flex items-center gap-1">{actions}</div>
              </header>
              <div
                className={`@container min-h-0 flex-1 ${fill ? 'overflow-hidden' : 'overflow-y-auto'}`}
                id="library"
                tabIndex={-1}
              >
                {children}
              </div>
            </div>
          </ResizablePanel>
          {side && (
            <ResizableHandle
              key="side-handle"
              withHandle
              aria-label={t('resizeAssistant')}
              className="z-10"
            />
          )}
          {side && (
            <ResizablePanel
              key="side-panel"
              id="side-panel"
              defaultSize={Math.min(sideWidth, room)}
              minSize={Math.min(320, room)}
              maxSize={room}
              panelRef={sidePanel}
            >
              {side}
            </ResizablePanel>
          )}
        </ResizablePanelGroup>
      </SidebarInset>
    </SidebarProvider>
  )
}
