// Types for the test-only MDict writer (tests/mdict-fixtures.mjs).
export function adler32(bytes: Uint8Array): number
export interface FixtureEntry {
  key: string
  body: string | Uint8Array
}
export interface FixtureOptions {
  version?: '1.2' | '2.0'
  encoding?: 'UTF-8' | 'UTF-16'
  compression?: 'zlib' | 'none'
  resource?: boolean
  keyBlockSize?: number
  recordBlockSize?: number
  splitRecordAt?: number
  caseSensitive?: 'Yes' | 'No'
  stripKey?: 'Yes' | 'No'
  encrypted?: string
}
export function makeDictionary(
  input: FixtureEntry[],
  options?: FixtureOptions
): { bytes: Buffer; keyBlocks: number; recordBlocks: number; firstRecordOffset: number }
export const textEntries: FixtureEntry[]
export const resourceEntries: FixtureEntry[]
