import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AiExamples, AiWebCitation, AiWebSource } from '../../../../shared/contracts/ai'
import { replyFiles } from '../../../../shared/contracts/reply-files'
import { Button } from '@/ui/button'
import { useI18n } from '@/i18n'
import { Checkbox } from '@/ui/checkbox'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/ui/table'
import { replyBody } from './state'

function safeUrl(value: string): string {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url.href
      : ''
  } catch {
    return ''
  }
}

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

type CitationLink = MarkdownNode & {
  url: string
  title: string
  data: { hProperties: { className: string[] } }
}

function addCitations(
  text: string,
  citations: readonly AiWebCitation[],
  sources: readonly AiWebSource[],
  label: (number: number, title: string) => string
) {
  const numbers = new Map(
    [...new Map(sources.map((source) => [source.url, source])).values()].map((source, index) => [
      source.url,
      { number: index + 1, title: source.title }
    ])
  )
  const markers = new Map<number, Map<string, CitationLink>>()
  for (const { url, end } of citations) {
    const source = numbers.get(url)
    if (!source || !safeUrl(url)) continue
    const at = markers.get(end) ?? new Map<string, CitationLink>()
    at.set(url, {
      type: 'link',
      url,
      title: label(source.number, source.title),
      data: { hProperties: { className: ['assistant-citation'] } },
      children: [{ type: 'text', value: `[${source.number}]` }]
    })
    markers.set(end, at)
  }
  const offsets = [...markers.keys()].sort((a, b) => a - b)
  return (root: MarkdownNode) => {
    if (!offsets.length) return
    const placed = new Set<number>()
    function at(offset: number): CitationLink[] {
      const references = markers.get(offset)
      if (!references || placed.has(offset)) return []
      placed.add(offset)
      return [...references.values()]
    }
    function visit(parent: MarkdownNode): void {
      if (!parent.children) return
      const inline = /^(paragraph|heading|emphasis|strong|delete|tableCell)$/.test(parent.type)
      parent.children = parent.children.flatMap((node) => {
        // Keep existing links intact. A citation at their closing boundary goes beside them.
        if (node.type !== 'link' && node.type !== 'linkReference') visit(node)
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        if (!inline || end === undefined) return [node]
        const tail = at(end)
        if (node.type !== 'text' || start === undefined || text.slice(start, end) !== node.value)
          return [node, ...tail]
        // Split literal text only where its offsets still agree with the Markdown source.
        const pieces: MarkdownNode[] = []
        let cursor = start
        for (const offset of offsets) {
          if (offset <= start || offset >= end || placed.has(offset)) continue
          pieces.push({ type: 'text', value: text.slice(cursor, offset) }, ...at(offset))
          cursor = offset
        }
        if (!pieces.length) return [node, ...tail]
        pieces.push({ type: 'text', value: text.slice(cursor, end) }, ...tail)
        return pieces
      })
    }
    visit(root)
  }
}

export function Markdown({
  text: content,
  citations: originalCitations = [],
  sources = [],
  complete = false,
  examples
}: {
  text: string
  citations?: readonly AiWebCitation[]
  sources?: readonly AiWebSource[]
  complete?: boolean
  examples?: AiExamples
}): React.JSX.Element {
  const { t } = useI18n()
  const [sourceError, setSourceError] = useState(false)
  const [fileError, setFileError] = useState(false)
  const [saving, setSaving] = useState(false)
  const { text, citations } = replyBody(content, examples, originalCitations)
  const files = complete ? replyFiles(text) : undefined
  if (!text.trim()) return <></>
  return (
    <div
      className="assistant-markdown min-w-0 text-sm leading-[1.7] [overflow-wrap:anywhere]"
      data-assistant-markdown
    >
      <ReactMarkdown
        remarkPlugins={[
          remarkGfm,
          () =>
            addCitations(text, citations, sources, (count, title) =>
              t('assistantCitationNumber', { count, title })
            )
        ]}
        skipHtml
        urlTransform={safeUrl}
        components={{
          a: ({ href, node, title, children }) => {
            const marker =
              Array.isArray(node?.properties.className) &&
              node.properties.className.includes('assistant-citation')
            return href ? (
              <a
                href={href}
                title={title}
                aria-label={marker ? title : undefined}
                className={marker ? 'assistant-citation' : 'underline underline-offset-4'}
                data-assistant-citation={marker ? href : undefined}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  setSourceError(false)
                  void window.ai.openSource(href).catch(() => setSourceError(true))
                }}
              >
                {children}
              </a>
            ) : (
              <>{children}</>
            )
          },
          // Spec D5: an image is shown as a link with its alt text, never loaded.
          img: ({ alt, src }) =>
            typeof src === 'string' && src ? (
              <a
                href={src}
                className="underline underline-offset-4"
                data-assistant-image-link
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  setSourceError(false)
                  void window.ai.openSource(src).catch(() => setSourceError(true))
                }}
              >
                {alt || src}
              </a>
            ) : (
              <>{alt}</>
            ),
          pre: ({ node, children }) => {
            const file = files?.get(node?.position?.start.line ?? 0)
            return file ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
                data-assistant-reply-file={file.name}
              >
                <span className="min-w-0 font-medium">{file.name}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => {
                    setSaving(true)
                    setFileError(false)
                    void window.ai
                      .saveReplyFile(file.name, file.content)
                      .then(
                        (result) => setFileError(result === 'failed'),
                        () => setFileError(true)
                      )
                      .finally(() => setSaving(false))
                  }}
                >
                  {t('assistantSaveReplyFile')}
                </Button>
              </div>
            ) : (
              <pre>{children}</pre>
            )
          },
          // Spec D5: a task list item is a disabled checkbox named by its state.
          input: ({ checked }) => (
            <Checkbox
              checked={!!checked}
              disabled
              aria-label={t(checked ? 'assistantTaskDone' : 'assistantTaskOpen')}
              data-assistant-task={checked ? 'done' : 'open'}
            />
          ),
          table: ({ children }) => <Table>{children}</Table>,
          thead: ({ children }) => <TableHeader>{children}</TableHeader>,
          tbody: ({ children }) => <TableBody>{children}</TableBody>,
          tr: ({ children }) => <TableRow>{children}</TableRow>,
          th: ({ children }) => <TableHead className="whitespace-normal">{children}</TableHead>,
          td: ({ children }) => <TableCell className="whitespace-normal">{children}</TableCell>
        }}
      >
        {text}
      </ReactMarkdown>
      {sourceError && (
        <p role="alert" className="text-destructive">
          {t('assistantOpenSourceFailed')}
        </p>
      )}
      {fileError && (
        <p role="alert" className="text-destructive">
          {t('assistantSaveReplyFileFailed')}
        </p>
      )}
    </div>
  )
}
