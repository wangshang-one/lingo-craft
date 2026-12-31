import type { ReactNode } from 'react'
import type { SpeechSource } from '../../../../shared/contracts/speech'
export type ReadingSpeech = (target: {
  readonly text: string
  readonly source: SpeechSource
}) => ReactNode
