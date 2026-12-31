import type { MessageKey } from '@/i18n'
import type { SpeechErrorCode } from '../../../../shared/contracts/speech'

export const speechErrorKey = (code: SpeechErrorCode): MessageKey =>
  code === 'audio_damaged'
    ? 'audioDamaged'
    : code === 'audio_unreadable'
      ? 'audioUnreadable'
      : code === 'not_configured'
        ? 'speechErrorNotConfigured'
        : code === 'unauthorized'
          ? 'speechErrorUnauthorized'
          : code === 'rate_limited'
            ? 'speechErrorRateLimited'
            : code === 'network'
              ? 'speechErrorNetwork'
              : code === 'service_unavailable'
                ? 'speechErrorUnavailable'
                : code === 'invalid_request'
                  ? 'speechErrorInvalid'
                  : code === 'encryption_unavailable'
                    ? 'speechEncryptionUnavailable'
                    : 'speechErrorFailed'

export const PROVIDER_NAME = { google: 'Google', azure: 'Azure' } as const

export const locationKey = (state: string) =>
  state === 'deleted' ? 'spaceDeleted' : state === 'expired' ? 'spaceExpired' : 'spaceMissing'
