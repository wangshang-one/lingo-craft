import type { MessageKey } from './messages'

// Reasoning effort names as the services use them, shown in the app's words.
// Shared by Settings → AI services and the assistant's model menu (0116).
export const EFFORT_KEY: Readonly<Record<string, MessageKey>> = {
  none: 'aiEffortNone',
  minimal: 'aiEffortMinimal',
  low: 'aiEffortLow',
  medium: 'aiEffortMedium',
  high: 'aiEffortHigh',
  xhigh: 'aiEffortXhigh',
  max: 'aiEffortMax',
  ultra: 'aiEffortUltra'
}
