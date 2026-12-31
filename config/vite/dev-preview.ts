import { randomBytes } from 'node:crypto'
import type { UserConfig } from 'vite'

// A fresh nonce per local dev-server session; never used in production HTML.
export function devPreviewConfig(): UserConfig {
  const nonce = randomBytes(18).toString('base64')
  return {
    html: { cspNonce: nonce },
    server: { host: 'localhost', port: 5173, strictPort: true },
    plugins: [
      {
        name: 'lingo-craft:dev-preview-csp',
        apply: 'serve',
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            // Authorize Vite/React's nonce-bearing preamble without permitting
            // arbitrary inline scripts or changing the checked-in policy.
            return html.replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`)
          }
        }
      }
    ]
  }
}
