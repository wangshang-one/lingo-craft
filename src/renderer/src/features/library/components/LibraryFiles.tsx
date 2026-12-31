// Files tree adapted from shadcn/ui sidebar-11 (MIT); see docs/licenses/shadcn-ui.txt.
import { useMemo, useState } from 'react'
import { ChevronRight, Files, FileText, Folder, FolderOpen, Headphones } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import {
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  useSidebar
} from '@/ui/sidebar'
import { buildFileTree, type FileTreeNode } from '../fileTree'
import { useLibraryWorkspace } from '../LibraryWorkspace'
import { useI18n } from '@/i18n'

function TreeItems({
  nodes,
  active,
  onNavigate
}: {
  nodes: FileTreeNode[]
  active: boolean
  onNavigate(): void
}): React.JSX.Element {
  const [limit, setLimit] = useState(100)
  const { t } = useI18n()
  return (
    <>
      {nodes.slice(0, limit).map((node) => (
        <TreeNode
          key={`${node.kind}:${node.path}`}
          node={node}
          active={active}
          onNavigate={onNavigate}
        />
      ))}
      {nodes.length > limit && (
        <SidebarMenuItem>
          <SidebarMenuButton
            onClick={() => setLimit(limit + 100)}
            className="text-muted-foreground"
          >
            {t('showNext', { count: Math.min(100, nodes.length - limit) })}
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
    </>
  )
}

function TreeNode({
  node,
  active,
  onNavigate
}: {
  node: FileTreeNode
  active: boolean
  onNavigate(): void
}): React.JSX.Element {
  const { folder, selectedFile, navigate, busy } = useLibraryWorkspace()
  const { isMobile, setOpenMobile } = useSidebar()
  const [open, setOpen] = useState(false)
  const { t } = useI18n()
  function select(): void {
    onNavigate()
    if (node.kind === 'directory') {
      navigate(node.path)
      setOpen(true)
    } else {
      navigate(node.path.split('/').slice(0, -1).join('/'), node.path)
      if (isMobile) setOpenMobile(false)
    }
  }
  if (node.kind === 'file')
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          data-file-path={node.path}
          title={node.path}
          isActive={active && selectedFile === node.path}
          aria-pressed={active && selectedFile === node.path}
          aria-current={active && selectedFile === node.path ? 'page' : undefined}
          disabled={busy}
          className="group-has-data-[sidebar=menu-action]/menu-item:pr-2"
          onClick={select}
        >
          {node.file.kind === 'audio' ? (
            <Headphones aria-hidden="true" />
          ) : (
            <FileText aria-hidden="true" />
          )}
          <span>{node.name}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    )
  return (
    <SidebarMenuItem>
      <Collapsible open={open} onOpenChange={setOpen}>
        <SidebarMenuButton
          data-folder-path={node.path}
          title={node.path}
          isActive={active && !selectedFile && folder === node.path}
          aria-pressed={active && !selectedFile && folder === node.path}
          aria-current={active && !selectedFile && folder === node.path ? 'page' : undefined}
          disabled={busy}
          onClick={select}
          className="pr-7"
        >
          {open ? <FolderOpen aria-hidden="true" /> : <Folder aria-hidden="true" />}
          <span>{node.name}</span>
        </SidebarMenuButton>
        <CollapsibleTrigger asChild>
          <SidebarMenuAction
            aria-label={t(open ? 'collapseFolder' : 'expandFolder', { path: node.path })}
          >
            <ChevronRight aria-hidden="true" className={open ? 'rotate-90' : ''} />
          </SidebarMenuAction>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub>
            {open && <TreeItems nodes={node.children} active={active} onNavigate={onNavigate} />}
          </SidebarMenuSub>
        </CollapsibleContent>
      </Collapsible>
    </SidebarMenuItem>
  )
}

export function LibraryFiles({
  active,
  onNavigate
}: {
  active: boolean
  onNavigate(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const { library, busy, error, folder, selectedFile, navigate, choose } = useLibraryWorkspace()
  const { isMobile, setOpenMobile, state, setOpen } = useSidebar()
  const [expanded, setExpanded] = useState(false)
  const tree = useMemo(() => buildFileTree(library?.files ?? []), [library])

  function openLibrary(): void {
    onNavigate()
    if (isMobile) setOpenMobile(false)
  }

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
            {library ? (
              <>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    data-library-root
                    title={library.root}
                    isActive={active && !folder && !selectedFile}
                    aria-current={active && !folder && !selectedFile ? 'page' : undefined}
                    disabled={busy}
                    onClick={() => {
                      openLibrary()
                      navigate('')
                    }}
                  >
                    <FolderOpen aria-hidden="true" />
                    <span>{library.name}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <TreeItems
                  key={library.root}
                  nodes={tree}
                  active={active}
                  onNavigate={onNavigate}
                />
                {library.truncated && (
                  <li className="px-2 py-1 text-xs text-muted-foreground">{t('incomplete')}</li>
                )}
              </>
            ) : (
              <>
                <SidebarMenuItem>
                  <SidebarMenuButton data-files-choose disabled={busy} onClick={choose}>
                    <FolderOpen aria-hidden="true" />
                    <span>{t('chooseFolder')}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {!active && error && (
                  <li role="status" className="px-2 py-1 text-xs text-destructive">
                    {t(error)}
                  </li>
                )}
              </>
            )}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}
