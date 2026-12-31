import type { DictionaryStyle } from '../../../../shared/contracts/dictionary'

// CSS for one imported dictionary's entry frame (0058, 0108). Used by lookup
// results and by the style editor's preview, so both always look the same.
// Every adjustment is "leave as is" unless chosen; rules use !important only
// where the dictionary's own CSS would otherwise win.

const FONTS = {
  sans: 'system-ui, "Noto Sans CJK JP", "Yu Gothic UI", "Microsoft YaHei UI", sans-serif',
  serif: '"Noto Serif CJK JP", "Yu Mincho", "SimSun", serif'
} as const

// Inverting the page and turning hue back keeps colours recognizable; pictures
// are inverted a second time so they look as they are.
const INVERT = 'invert(1) hue-rotate(180deg)'

// The text cannot leave the <style> element it is put in.
export const escapeStyleText = (css: string) => css.replace(/<\/(style)/gi, '<\\/$1')

export function frameStyle(
  style: DictionaryStyle | null | undefined,
  dark: boolean
): { loadOriginal: boolean; css: string } {
  if (!style || style.mode === 'original') return { loadOriginal: true, css: '' }
  const rules: string[] = []
  if (style.fontFamily !== 'dictionary')
    rules.push(`body{font-family:${FONTS[style.fontFamily]}!important}`)
  if (style.fontScale !== 100) rules.push(`body{zoom:${style.fontScale / 100}}`)
  if (style.lineHeight !== null)
    rules.push(`body,body *{line-height:${style.lineHeight}!important}`)
  if (style.contentWidth !== null)
    rules.push(
      `body{max-width:${style.contentWidth}px;margin-left:auto!important;margin-right:auto!important;box-sizing:border-box}`
    )
  if (style.paragraphSpacing !== null)
    rules.push(
      `p{margin-top:${style.paragraphSpacing}em!important;margin-bottom:${style.paragraphSpacing}em!important}`
    )
  if (style.imageMaxHeight !== null)
    rules.push(
      `img{max-height:${style.imageMaxHeight}px!important;max-width:100%!important;width:auto!important;height:auto!important}`
    )
  if (style.colors === 'theme' && dark)
    rules.push(
      // The root gets the inverted page colour itself: with no root background,
      // the body's white would be painted by the canvas, outside the filter.
      `html{background:#000!important}body{background:#fff;filter:${INVERT}}img,video,picture,svg,[style*="background-image"]{filter:${INVERT}}`
    )
  const custom = style.mode === 'custom'
  if (custom && style.css) rules.push(escapeStyleText(style.css))
  return { loadOriginal: !(custom && style.replaceOriginal), css: rules.join('\n') }
}
