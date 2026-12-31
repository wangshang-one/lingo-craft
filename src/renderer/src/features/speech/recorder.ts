import { SPEAKING_MAX_SECONDS } from '../../../../shared/contracts/speech'

// Recording for speaking practice (0089, following 0021). The page asks the host
// to arm the microphone, then opens it; stopping or cancelling closes it at once
// so the system's microphone indicator goes off. Chromium's MediaRecorder records;
// on stop the recording is decoded at 16 kHz and written as a 16-bit mono WAV,
// the format Azure's assessment accepts. (An audio worklet would need a module
// script, which the page cannot load from file:// under its CSP.)

const RATE = 16_000

export interface Recording {
  readonly wav: Uint8Array
  readonly durationMs: number
  // Loudest sample, 0–1: used to catch an empty recording before sending it.
  readonly peak: number
}

export interface ActiveRecording {
  stop(): Promise<Recording>
  cancel(): void
  // Called with elapsed milliseconds while recording; at the limit it stops itself.
  readonly started: number
}

export type RecorderError = 'denied' | 'no_device' | 'failed'

function encodeWav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string) =>
    [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)))
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
  })
  return bytes
}

// Nothing here may leave the page waiting forever.
const within = <T>(promise: Promise<T>, ms = 15_000): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
  ])

export async function startRecording(onLimit: () => void): Promise<ActiveRecording> {
  await window.speech.armMicrophone()
  let stream: MediaStream
  let acceptingStream = true
  try {
    stream = await within(
      navigator.mediaDevices
        .getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
          video: false
        })
        .then((received) => {
          if (!acceptingStream) {
            for (const track of received.getTracks()) track.stop()
            throw new Error('microphone request expired')
          }
          return received
        })
    )
  } catch (error) {
    const name = error instanceof DOMException ? error.name : ''
    throw (
      name === 'NotAllowedError' || name === 'SecurityError'
        ? 'denied'
        : name === 'NotFoundError' || name === 'NotReadableError'
          ? 'no_device'
          : 'failed'
    ) satisfies RecorderError
  } finally {
    acceptingStream = false
  }
  const chunks: Blob[] = []
  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(stream)
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data)
    }
    recorder.start(250)
  } catch {
    for (const track of stream.getTracks()) track.stop()
    throw 'failed' satisfies RecorderError
  }
  let closed = false
  const limit = setTimeout(onLimit, SPEAKING_MAX_SECONDS * 1000 - 200)
  // Ends the recording and turns the microphone off.
  const close = async () => {
    if (closed) return
    closed = true
    clearTimeout(limit)
    if (recorder.state !== 'inactive')
      await within(
        new Promise<void>((resolve) => {
          recorder.onstop = () => resolve()
          recorder.stop()
        }),
        5_000
      ).catch(() => undefined)
    for (const track of stream.getTracks()) track.stop()
  }
  const started = performance.now()
  return {
    started,
    cancel: () => void close(),
    async stop() {
      await close()
      const encoded = await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer()
      // Decoding into a 16 kHz context also resamples to 16 kHz.
      const decoded = await within(
        new OfflineAudioContext(1, 1, RATE).decodeAudioData(encoded),
        10_000
      )
      const length = Math.min(decoded.length, SPEAKING_MAX_SECONDS * RATE)
      const samples = new Float32Array(length)
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const data = decoded.getChannelData(channel)
        for (let index = 0; index < length; index++)
          samples[index] += data[index] / decoded.numberOfChannels
      }
      let peak = 0
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
      return { wav: encodeWav(samples), durationMs: Math.round((length / RATE) * 1000), peak }
    }
  }
}
