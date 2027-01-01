import type { FolderStatus, MoveEnd, MoveOffer } from '../../../../shared/contracts/folder'
import type { MessageKey } from '@/i18n'

// What the page of the move says, and when (docs/architecture/library-folder-move.md, "The page").
type Translate = (key: MessageKey, values?: Record<string, string | number>) => string
type Move = Extract<MoveOffer, { kind: 'move' }>

/** The folder of the library lies in the one that the user picked. */
export function libraryIn(root: string) {
  const slash = root.includes('\\') || !root.includes('/') ? '\\' : '/'
  return root.replace(/[\\/]+$/, '') + slash + 'Lingo Craft'
}

export const refusals = {
  same: 'folderMoveSame',
  taken: 'folderMoveTaken',
  inside: 'folderMoveInside',
  program: 'folderProgram',
  older: 'folderOlder',
  'no-room': 'folderMoveNoRoom',
  'read-only': 'folderMoveReadOnly',
  unreadable: 'folderMoveUnreadable',
  'not-here': 'folderMoveNotHere'
} as const satisfies Record<Extract<MoveOffer, { kind: 'refused' }>['state'], MessageKey>

/** Only there does the answer count: Windows names no drive, and the old files go by it. */
export const needsSyncAnswer = (offer: MoveOffer) =>
  offer.kind === 'move' && offer.way === 'copy' && offer.enters === null

export function sizeOf(bytes: number, locale: string) {
  const step = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1
  return (
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / 1024 ** step) +
    ' ' +
    ['KB', 'MB', 'GB'][step - 1]
  )
}

export function offerLines(offer: Move, t: Translate, locale: string) {
  const drive = offer.leaves || t('driveUnnamed')
  const lines = [t('folderMoveSize', { count: offer.files, size: sizeOf(offer.bytes, locale) })]
  if (offer.way === 'copy') lines.push(t('folderMoveCopy'))
  if (offer.online && (offer.way === 'copy' || offer.leaves !== null))
    lines.push(t('folderMoveOnline', { count: offer.online }))
  if (offer.leaves !== null) {
    lines.push(t('folderMoveLeaves', { drive }))
    if (offer.way === 'rename') lines.push(t('folderMoveAsks', { drive }))
  }
  return lines
}

const reasons = {
  cancelled: undefined,
  back: undefined,
  'no-room': 'folderMoveNoRoom',
  unreadable: 'folderMoveFileUnreadable',
  busy: 'folderMoveBusy',
  changing: 'folderMoveChanging',
  failed: 'folderMoveFailed'
} as const satisfies Record<Extract<MoveEnd, { kind: 'kept' }>['why'], MessageKey | undefined>

export function resultOf(end: Exclude<MoveEnd, { kind: 'ask' }>): {
  reason?: MessageKey
  file?: string
  again: boolean
} {
  return end.kind === 'moved'
    ? { again: false }
    : { reason: reasons[end.why], file: end.file, again: end.why !== 'cancelled' }
}

/** Files at former places: what one order would remove, and how many of them came back. */
export function oldFiles(former: FolderStatus['former']) {
  const sum = (of: (item: NonNullable<typeof former>[number]) => number) =>
    former?.reduce((total, item) => total + of(item), 0) ?? 0
  const returned = sum((item) => item.returned ?? 0)
  const waiting = sum((item) => item.waiting)
  return { returned, others: waiting - returned, waiting, kept: sum((item) => item.left) - waiting }
}
