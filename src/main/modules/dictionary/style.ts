import {
  DICTIONARY_CSS_LIMIT,
  DICTIONARY_STYLE_CHOICES,
  type DictionaryStyle
} from '../../../shared/contracts/dictionary'

// Display style of an imported dictionary (0058, 0108). Every value must be one of
// the listed choices; anything else (a damaged row, a newer app's field value,
// a page sending something odd) is refused as a whole, so the dictionary is
// shown as it is rather than half-styled.

const MODES = ['original', 'adjusted', 'custom'] as const
const FONTS = ['dictionary', 'sans', 'serif'] as const
const COLORS = ['light', 'theme'] as const

const oneOf = <T>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value)
const choiceOrNull = (list: readonly number[], value: unknown) =>
  value === null || oneOf(list, value)

export function parseDictionaryStyle(value: unknown): DictionaryStyle | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const style = value as Record<string, unknown>
  const { mode, fontFamily, fontScale, lineHeight, contentWidth, paragraphSpacing } = style
  const { imageMaxHeight, colors, css, replaceOriginal } = style
  if (!oneOf(MODES, mode) || !oneOf(FONTS, fontFamily) || !oneOf(COLORS, colors)) return null
  if (!oneOf(DICTIONARY_STYLE_CHOICES.fontScale, fontScale)) return null
  if (!choiceOrNull(DICTIONARY_STYLE_CHOICES.lineHeight, lineHeight)) return null
  if (!choiceOrNull(DICTIONARY_STYLE_CHOICES.contentWidth, contentWidth)) return null
  if (!choiceOrNull(DICTIONARY_STYLE_CHOICES.paragraphSpacing, paragraphSpacing)) return null
  if (!choiceOrNull(DICTIONARY_STYLE_CHOICES.imageMaxHeight, imageMaxHeight)) return null
  if (typeof replaceOriginal !== 'boolean') return null
  if (typeof css !== 'string' || css.includes('\0')) return null
  if (new TextEncoder().encode(css).length > DICTIONARY_CSS_LIMIT) return null
  // A fixed field order, so the same style always gives the same stored text.
  return {
    mode,
    fontFamily,
    fontScale: fontScale as number,
    lineHeight: lineHeight as number | null,
    contentWidth: contentWidth as number | null,
    paragraphSpacing: paragraphSpacing as number | null,
    imageMaxHeight: imageMaxHeight as number | null,
    colors,
    css,
    replaceOriginal
  }
}

// Stored or synced text of a style; null when it is not a valid style.
export function readDictionaryStyle(json: string): DictionaryStyle | null {
  try {
    return parseDictionaryStyle(JSON.parse(json))
  } catch {
    return null
  }
}
