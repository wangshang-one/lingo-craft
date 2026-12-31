import type { AiErrorCode, AiTarget } from '../../../shared/contracts/ai'
import type { MessageKey } from './messages'

// Spec A9: the text of each error kind, the same in the assistant (replies,
// the model menu) and in Settings → AI services. No internal code is shown.
export const AI_ERROR_KEY: Readonly<Record<AiErrorCode, MessageKey>> = {
  invalid_request: 'aiErrorLocalInvalid',
  request_rejected: 'aiErrorInvalid',
  key_format: 'aiErrorKeyFormat',
  client_configuration: 'aiErrorClientConfiguration',
  no_compatible_models: 'aiErrorNoCompatibleModels',
  encryption_unavailable: 'speechEncryptionUnavailable',
  not_configured: 'aiErrorNotConfigured',
  plan_usage_disabled: 'aiErrorPlanDisabled',
  sign_in_cancelled: 'aiErrorSignInCancelled',
  sign_in_declined: 'aiErrorSignInDeclined',
  sign_in_timeout: 'aiErrorSignInTimeout',
  sign_in_failed: 'aiErrorSignInFailed',
  unauthorized: 'aiErrorUnauthorized',
  forbidden: 'aiErrorForbidden',
  not_eligible: 'aiErrorNotEligible',
  usage_limit: 'aiErrorUsageLimit',
  rate_limited: 'aiErrorRateLimited',
  unsupported: 'aiErrorUnsupported',
  refused: 'aiErrorRefused',
  network: 'aiErrorNetwork',
  timeout: 'aiErrorTimeout',
  unreadable_reply: 'aiErrorUnreadable',
  service_unavailable: 'aiErrorUnavailable',
  search_unavailable: 'aiErrorSearchUnavailable',
  attachment_missing: 'aiErrorAttachmentMissing',
  failed: 'aiErrorFailed'
}

// Spec A9: what an error offers. "usage" opens the ChatGPT plan usage page and
// applies only to the ChatGPT account; with an API key the quota opens AI
// settings and a rate limit offers nothing.
export type AiErrorAction = 'settings' | 'usage' | null
export function aiErrorAction(
  code: AiErrorCode,
  target: AiTarget | null | undefined
): AiErrorAction {
  switch (code) {
    case 'usage_limit':
      return target === 'chatgpt' ? 'usage' : 'settings'
    case 'rate_limited':
      return target === 'chatgpt' ? 'usage' : null
    case 'unauthorized':
    case 'forbidden':
    case 'request_rejected':
    case 'search_unavailable':
    case 'unsupported':
    case 'not_configured':
    case 'not_eligible':
    case 'plan_usage_disabled':
    case 'client_configuration':
      return 'settings'
    default:
      return null
  }
}

// Spec C5: why a signed-in ChatGPT account cannot send, and what it offers:
// enabling the plan, a new sign-in, or nothing (the service resumes renewal).
export function planBlock(entry: {
  readonly planUsage: boolean
  readonly planWaiting?: true
  readonly renewalUnconfirmed?: true
}): { readonly reason: MessageKey; readonly action: 'enable' | 'signIn' | null } {
  if (!entry.planUsage) return { reason: 'aiPlanEnableReason', action: 'enable' }
  if (entry.renewalUnconfirmed)
    return { reason: 'aiPlanRenewalUnconfirmedReason', action: 'signIn' }
  if (entry.planWaiting) return { reason: 'aiPlanWaitingReason', action: null }
  return { reason: 'aiPlanSignInAgainReason', action: 'signIn' }
}
