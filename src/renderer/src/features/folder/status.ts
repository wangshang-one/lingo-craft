import type { DriveStatus, FolderStatus } from '../../../../shared/contracts/folder'

export function statusLine(status: FolderStatus, long: boolean) {
  if (status.state === 'older') return 'folderOlder'
  if (!status.root) return 'folderNone'
  if (!status.library) return 'folderWaiting'
  if (status.state === 'arriving' || status.state === 'missing' || status.state === 'none')
    return 'folderMissing'
  if (status.state === 'other') return 'folderOther'
  if (status.state === 'newer' || status.held) return 'folderNewer'
  if (status.state === 'damaged') return 'folderDamaged'
  if (status.state === 'unreadable') return 'folderUnreadable'
  if (status.waiting === null) return 'folderUnknown'
  if (status.waiting) return status.waiting === 1 ? 'folderOne' : 'folderPending'
  if (status.running && long) return status.checkedAt ? 'folderLong' : 'folderFirstLong'
  if (status.failed || status.skipped.length) return 'folderIncomplete'
  return status.checkedAt ? 'folderChecked' : 'folderChecking'
}

// The sign of the cloud drive stands only beside a folder that is in order, and "confirmed" only
// when it holds everything of this computer: the drive does not know what still waits for it.
export function driveLine(status: FolderStatus): Exclude<DriveStatus, { state: 'unknown' }> | null {
  const { drive } = status
  const inOrder =
    status.state === 'ours' &&
    !status.failed &&
    !status.held &&
    !status.skipped.length &&
    status.waiting !== null
  if (drive.state === 'unknown' || !inOrder) return null
  return drive.state === 'confirmed' && status.waiting !== 0 ? null : drive
}
