import type { LibraryFile } from '../../../../shared/contracts/library'

const fileOrder = new Intl.Collator('zh-CN', { numeric: true })

export type FileTreeNode =
  | { kind: 'file'; name: string; path: string; file: LibraryFile }
  | { kind: 'directory'; name: string; path: string; children: FileTreeNode[] }

interface Branch {
  name: string
  path: string
  directories: Map<string, Branch>
  files: FileTreeNode[]
}

export function buildFileTree(files: LibraryFile[]): FileTreeNode[] {
  const root: Branch = { name: '', path: '', directories: new Map(), files: [] }
  for (const file of files) {
    const parts = file.relativePath.split('/')
    let branch = root
    for (const name of parts.slice(0, -1)) {
      let next = branch.directories.get(name)
      if (!next) {
        next = {
          name,
          path: branch.path ? `${branch.path}/${name}` : name,
          directories: new Map(),
          files: []
        }
        branch.directories.set(name, next)
      }
      branch = next
    }
    branch.files.push({ kind: 'file', name: file.name, path: file.relativePath, file })
  }
  function children(branch: Branch): FileTreeNode[] {
    return [
      ...Array.from(branch.directories.values())
        .sort((a, b) => fileOrder.compare(a.name, b.name))
        .map((directory): FileTreeNode => ({
          kind: 'directory',
          name: directory.name,
          path: directory.path,
          children: children(directory)
        })),
      ...branch.files.sort((a, b) => fileOrder.compare(a.name, b.name))
    ]
  }
  return children(root)
}

export function isInFolder(relativePath: string, folder: string): boolean {
  return !folder || relativePath.startsWith(folder + '/')
}
