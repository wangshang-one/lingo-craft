import type {
  NoteBody,
  NoteObjectReference,
  NoteAssetReference,
  NoteSourceReference
} from '../../../shared/contracts/notes'
import { freezeNoteValue, NoteFormatError, parseNoteJson } from './json'

export interface NoteBodyBudget {
  readonly maxCodeUnits: number
  readonly maxDepth: number
  readonly maxNodes: number
  readonly maxTableColumns: number
}

export type NoteReferenceUse =
  | { readonly usage: 'object'; readonly useId: string; readonly reference: NoteObjectReference }
  | { readonly usage: 'source'; readonly useId: string; readonly reference: NoteSourceReference }
  | { readonly usage: 'media'; readonly useId: string; readonly reference: NoteAssetReference }

export type NoteBodyInspection =
  | {
      readonly kind: 'editable'
      readonly raw: string
      readonly body: NoteBody
      readonly blockIds: readonly string[]
      readonly references: readonly NoteReferenceUse[]
    }
  | {
      readonly kind: 'read_only' | 'invalid'
      readonly raw: string
      readonly issue: { readonly code: string; readonly location: string }
    }

// `any` is confined to this runtime validator; none escapes without shape checks.
type Data = Record<string, any>
const objectTypes = new Set([
  'note',
  'resource',
  'entry',
  'grammar',
  'excerpt',
  'exercise',
  'course',
  'dictionary-entry'
])
const markTypes = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'link', 'language'])
const inlineTypes = new Set(['text', 'hardBreak', 'objectLink', 'sourceReference'])
const blockTypes = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'codeBlock',
  'horizontalRule',
  'table',
  'managedMedia'
])

function invalid(code: string, location: string): never {
  throw new NoteFormatError(code, location)
}
function unsupported(code: string, location: string): never {
  throw new NoteFormatError(code, location, true)
}
export function noteObject(
  value: unknown,
  location: string,
  required: readonly string[],
  optional: readonly string[] = []
): Data {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid('expected_object', location)
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    invalid('non_json_object', location)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!
    if (typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor))
      invalid('non_json_property', location)
  }
  const result = value as Data
  for (const key of required)
    if (!Object.hasOwn(result, key)) invalid('missing_field', `${location}.${key}`)
  for (const key of Object.keys(result))
    if (!required.includes(key) && !optional.includes(key))
      unsupported('unknown_field', `${location}.${key}`)
  return result
}
function text(value: unknown, location: string, nonempty = false): asserts value is string {
  if (typeof value !== 'string' || (nonempty && value.length === 0))
    invalid('expected_string', location)
}
function integer(
  value: unknown,
  location: string,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER
): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum)
    invalid('invalid_integer', location)
}
function positive(value: unknown, location: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    invalid('invalid_dimension', location)
}
function list(value: unknown, location: string, minimum = 0): any[] {
  if (!Array.isArray(value) || value.length < minimum) invalid('invalid_content', location)
  return value
}

function objectReference(value: unknown, location: string): NoteObjectReference {
  const ref = noteObject(
    value,
    location,
    ['libraryId', 'objectType', 'objectId', 'mode'],
    ['revision', 'blockId']
  )
  text(ref.libraryId, `${location}.libraryId`, true)
  text(ref.objectId, `${location}.objectId`, true)
  if (!objectTypes.has(ref.objectType)) unsupported('unsupported_object_type', location)
  if (ref.mode === 'fixed') text(ref.revision, `${location}.revision`, true)
  else if (ref.mode !== 'current') unsupported('unsupported_reference_mode', location)
  else if (Object.hasOwn(ref, 'revision')) invalid('current_reference_has_revision', location)
  if (Object.hasOwn(ref, 'blockId')) {
    if (ref.objectType !== 'note') invalid('block_link_requires_note', location)
    text(ref.blockId, `${location}.blockId`, true)
  }
  return ref as NoteObjectReference
}

function assetReference(value: unknown, location: string): NoteAssetReference {
  const ref = noteObject(value, location, ['libraryId', 'assetId', 'revision'])
  for (const field of ['libraryId', 'assetId', 'revision'])
    text(ref[field], `${location}.${field}`, true)
  return ref as NoteAssetReference
}

function quote(value: unknown, location: string): void {
  const data = noteObject(value, location, ['exact', 'prefix', 'suffix'])
  for (const field of ['exact', 'prefix', 'suffix']) text(data[field], `${location}.${field}`)
}
function rectangle(value: unknown, location: string, width: number, height: number): void {
  const data = noteObject(value, location, ['x', 'y', 'width', 'height'])
  for (const field of ['x', 'y'])
    if (typeof data[field] !== 'number' || !Number.isFinite(data[field]) || data[field] < 0)
      invalid('invalid_rectangle', location)
  positive(data.width, location)
  positive(data.height, location)
  if (data.x + data.width > width || data.y + data.height > height)
    invalid('rectangle_out_of_bounds', location)
}
function sourceReference(value: unknown, location: string): NoteSourceReference {
  const source = noteObject(value, location, ['target', 'carrierRevision', 'locator'])
  const target = objectReference(source.target, `${location}.target`)
  if (target.mode !== 'fixed') invalid('source_requires_fixed_revision', location)
  if (Object.hasOwn(target, 'blockId')) invalid('source_target_has_block_link', location)
  text(source.carrierRevision, `${location}.carrierRevision`, true)
  const at = `${location}.locator`
  const locator = noteObject(
    source.locator,
    at,
    ['kind'],
    [
      'pageIndex',
      'rotation',
      'coordinateSpace',
      'rectangles',
      'quote',
      'trackId',
      'startMs',
      'endMs',
      'captureRevision',
      'selector',
      'documentId',
      'cfi',
      'blockId',
      'startOffset',
      'endOffset',
      'offsetUnit',
      'originalWidth',
      'originalHeight',
      'rectangle'
    ]
  )
  switch (locator.kind) {
    case 'pdf':
      noteObject(
        locator,
        at,
        ['kind', 'pageIndex', 'rotation', 'coordinateSpace', 'rectangles'],
        ['quote']
      )
      integer(locator.pageIndex, at, 0)
      if (![0, 90, 180, 270].includes(locator.rotation)) invalid('invalid_rotation', at)
      if (locator.coordinateSpace !== 'normalized-unrotated-page')
        unsupported('unsupported_coordinate_space', at)
      list(locator.rectangles, at, 1).forEach((r, i) =>
        rectangle(r, `${at}.rectangles[${i}]`, 1, 1)
      )
      break
    case 'media':
      noteObject(locator, at, ['kind', 'trackId', 'startMs', 'endMs'], ['quote'])
      text(locator.trackId, at, true)
      integer(locator.startMs, at, 0)
      integer(locator.endMs, at, locator.startMs + 1)
      break
    case 'web':
      noteObject(locator, at, ['kind', 'captureRevision', 'quote'], ['selector'])
      text(locator.captureRevision, at, true)
      if (Object.hasOwn(locator, 'selector')) text(locator.selector, at, true)
      break
    case 'epub':
      noteObject(locator, at, ['kind', 'documentId', 'cfi'], ['quote'])
      text(locator.documentId, at, true)
      text(locator.cfi, at, true)
      break
    case 'note-block':
      noteObject(locator, at, ['kind', 'blockId', 'startOffset', 'endOffset', 'offsetUnit'])
      text(locator.blockId, at, true)
      integer(locator.startOffset, at, 0)
      integer(locator.endOffset, at, locator.startOffset + 1)
      if (locator.offsetUnit !== 'utf16') unsupported('unsupported_offset_unit', at)
      break
    case 'image':
      noteObject(locator, at, ['kind', 'originalWidth', 'originalHeight', 'rectangle'])
      integer(locator.originalWidth, at, 1)
      integer(locator.originalHeight, at, 1)
      rectangle(locator.rectangle, at, locator.originalWidth, locator.originalHeight)
      break
    default:
      unsupported('unsupported_locator', at)
  }
  if (target.objectType !== (locator.kind === 'note-block' ? 'note' : 'resource'))
    invalid('source_target_mismatch', location)
  if (Object.hasOwn(locator, 'quote')) quote(locator.quote, `${at}.quote`)
  return source as NoteSourceReference
}

export function validNoteBudget(budget: NoteBodyBudget): void {
  if (
    !budget ||
    !['maxCodeUnits', 'maxDepth', 'maxNodes', 'maxTableColumns'].every(
      (key) =>
        Number.isSafeInteger(budget[key as keyof NoteBodyBudget]) &&
        budget[key as keyof NoteBodyBudget] > 0
    ) ||
    budget.maxDepth > 256
  )
    invalid('invalid_budget', '$')
}

export function inspectNoteBody(raw: string, budget: NoteBodyBudget): NoteBodyInspection {
  try {
    validNoteBudget(budget)
    if (typeof raw !== 'string') invalid('expected_json_text', '$')
    const body = noteObject(
      parseNoteJson(raw, budget.maxCodeUnits, budget.maxDepth),
      '$',
      ['schemaVersion'],
      ['document']
    )
    if (body.schemaVersion !== 1) unsupported('unsupported_schema', '$.schemaVersion')
    noteObject(body, '$', ['schemaVersion', 'document'])
    const root = noteObject(body.document, '$.document', ['type', 'content'])
    if (root.type !== 'doc') invalid('expected_doc', '$.document')
    const ids = new Set<string>(),
      uses = new Set<string>()
    const references: NoteReferenceUse[] = []
    let count = 0
    function node(value: unknown, at: string): Data {
      if (++count > budget.maxNodes) invalid('node_limit', at)
      return noteObject(value, at, ['type'], ['attrs', 'content', 'text', 'marks'])
    }
    function blockId(attrs: Data, at: string): void {
      text(attrs.blockId, `${at}.blockId`, true)
      if (ids.has(attrs.blockId)) invalid('duplicate_block_id', at)
      ids.add(attrs.blockId)
    }
    function use(value: NoteReferenceUse, at: string): void {
      text(value.useId, at, true)
      // Media uses block identity; inline references have a separate namespace.
      const key = `${value.usage === 'media' ? 'block' : 'inline'}:${value.useId}`
      if (uses.has(key)) invalid('duplicate_reference_id', at)
      uses.add(key)
      references.push(value)
    }
    function marks(value: unknown, at: string): void {
      const items = list(value, at),
        seen = new Set<string>()
      for (const [i, item] of items.entries()) {
        const loc = `${at}[${i}]`,
          mark = noteObject(item, loc, ['type'], ['attrs'])
        if (!markTypes.has(mark.type)) unsupported('unknown_mark', loc)
        if (seen.has(mark.type)) invalid('duplicate_mark', loc)
        seen.add(mark.type)
        if (mark.type === 'link') {
          const attrs = noteObject(mark.attrs, loc, ['href'], ['title'])
          text(attrs.href, loc, true)
          if (!/^(https?:\/\/|mailto:)/i.test(attrs.href)) invalid('unsupported_link_scheme', loc)
          if (/[\u0000-\u0020\u007f]/u.test(attrs.href)) invalid('invalid_link', loc)
          try {
            const url = new URL(attrs.href)
            if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) invalid('invalid_link', loc)
          } catch {
            invalid('invalid_link', loc)
          }
          if (Object.hasOwn(attrs, 'title')) text(attrs.title, loc)
        } else if (mark.type === 'language') {
          const attrs = noteObject(mark.attrs, loc, ['tag'])
          text(attrs.tag, loc, true)
        } else if (Object.hasOwn(mark, 'attrs')) unsupported('unknown_mark_attribute', loc)
      }
      if (seen.has('code') && seen.size > 1) invalid('code_mark_combination', at)
      // Marks are a set by this schema; text/node arrays remain ordered.
      items.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    }
    function inline(value: unknown, at: string): void {
      const item = node(value, at)
      if (!inlineTypes.has(item.type)) {
        if (blockTypes.has(item.type)) invalid('block_in_inline_content', at)
        unsupported('unknown_node', at)
      }
      if (item.type === 'text') {
        noteObject(item, at, ['type', 'text'], ['marks'])
        text(item.text, at, true)
        if (Object.hasOwn(item, 'marks')) marks(item.marks, `${at}.marks`)
      } else if (item.type === 'hardBreak') noteObject(item, at, ['type'], ['marks'])
      else if (item.type === 'objectLink') {
        noteObject(item, at, ['type', 'attrs'], ['marks'])
        const a = noteObject(item.attrs, at, ['refId', 'label', 'target'])
        text(a.label, at)
        use(
          { usage: 'object', useId: a.refId, reference: objectReference(a.target, `${at}.target`) },
          at
        )
      } else {
        noteObject(item, at, ['type', 'attrs'], ['marks'])
        const a = noteObject(item.attrs, at, ['refId', 'label', 'source'])
        text(a.label, at)
        use(
          { usage: 'source', useId: a.refId, reference: sourceReference(a.source, `${at}.source`) },
          at
        )
      }
      if (item.type !== 'text' && Object.hasOwn(item, 'marks')) marks(item.marks, `${at}.marks`)
      if (Array.isArray(item.marks) && item.marks.length === 0) delete item.marks
    }
    function table(rows: Data[], at: string): void {
      const width = rows[0].content.reduce((sum: number, c: Data) => sum + c.attrs.colspan, 0)
      if (!width || width > budget.maxTableColumns) invalid('table_width_limit', at)
      let spans = Array<number>(width).fill(0)
      const widths = Array<number>(width).fill(0)
      const placements: { cell: Data; column: number }[] = []
      for (const [index, row] of rows.entries()) {
        const occupied = spans.map((n) => n > 0),
          next = spans.map((n) => Math.max(n - 1, 0))
        let column = 0
        for (const cell of row.content as Data[]) {
          while (occupied[column]) column++
          const { colspan, rowspan } = cell.attrs
          if (column + colspan > width || index + rowspan > rows.length)
            invalid('table_span_out_of_bounds', at)
          placements.push({ cell, column })
          for (let k = column; k < column + colspan; k++) {
            if (occupied[k]) invalid('overlapping_table_cells', at)
            occupied[k] = true
            next[k] = rowspan - 1
            const proposed = cell.attrs.colwidth?.[k - column] ?? 0
            if (proposed > 0) {
              if (widths[k] > 0 && widths[k] !== proposed) invalid('conflicting_column_widths', at)
              widths[k] = proposed
            }
          }
          column += colspan
        }
        if (occupied.some((v) => !v)) invalid('ragged_table', at)
        spans = next
      }
      // Column width is one fact across all rows; zero means unspecified.
      for (const { cell, column } of placements) {
        const slice = widths.slice(column, column + cell.attrs.colspan)
        cell.attrs.colwidth = slice.some((value) => value > 0) ? slice : null
      }
    }
    function block(value: unknown, at: string, context = 'block'): void {
      const item = node(value, at)
      const nested = ['listItem', 'tableRow', 'tableCell', 'tableHeader'].includes(item.type)
      if (
        context === 'block'
          ? !blockTypes.has(item.type)
          : context === 'cell'
            ? !['tableCell', 'tableHeader'].includes(item.type)
            : item.type !== context
      ) {
        if (inlineTypes.has(item.type) || blockTypes.has(item.type) || nested)
          invalid('invalid_child_node', at)
        unsupported('unknown_node', at)
      }
      const atom = ['horizontalRule', 'managedMedia'].includes(item.type)
      noteObject(item, at, atom ? ['type', 'attrs'] : ['type', 'attrs', 'content'])
      let fields = ['blockId'],
        optional: string[] = []
      if (item.type === 'heading') fields.push('level')
      if (item.type === 'orderedList') fields.push('start')
      if (item.type === 'codeBlock') fields.push('language')
      if (['tableCell', 'tableHeader'].includes(item.type))
        fields.push('colspan', 'rowspan', 'colwidth')
      if (item.type === 'managedMedia') {
        fields.push('mediaKind', 'asset', 'alt', 'title')
        optional = ['width', 'height']
      }
      const attrs = noteObject(item.attrs, `${at}.attrs`, fields, optional)
      blockId(attrs, at)
      if (item.type === 'heading') integer(attrs.level, at, 1, 6)
      if (item.type === 'orderedList') integer(attrs.start, at, 1)
      if (item.type === 'codeBlock' && attrs.language !== null) text(attrs.language, at, true)
      if (item.type === 'managedMedia') {
        if (!['image', 'audio', 'video', 'file'].includes(attrs.mediaKind))
          unsupported('unsupported_media_kind', at)
        text(attrs.alt, at)
        text(attrs.title, at)
        for (const field of ['width', 'height'])
          if (Object.hasOwn(attrs, field)) positive(attrs[field], at)
        use(
          {
            usage: 'media',
            useId: attrs.blockId,
            reference: assetReference(attrs.asset, `${at}.asset`)
          },
          at
        )
      }
      if (atom) return
      const children = list(
        item.content,
        `${at}.content`,
        ['paragraph', 'heading', 'codeBlock', 'tableRow'].includes(item.type) ? 0 : 1
      )
      if (item.type === 'listItem' && children[0]?.type !== 'paragraph')
        invalid('list_item_requires_paragraph', at)
      if (['tableCell', 'tableHeader'].includes(item.type)) {
        integer(attrs.colspan, at, 1, budget.maxTableColumns)
        integer(attrs.rowspan, at, 1, budget.maxNodes)
        if (attrs.colwidth !== null && list(attrs.colwidth, at).length !== attrs.colspan)
          invalid('invalid_column_widths', at)
        if (attrs.colwidth !== null) attrs.colwidth.forEach((w: unknown) => integer(w, at, 0))
      }
      children.forEach((child, i) => {
        const loc = `${at}.content[${i}]`
        if (['paragraph', 'heading'].includes(item.type)) inline(child, loc)
        else if (item.type === 'codeBlock') {
          const content = node(child, loc)
          noteObject(content, loc, ['type', 'text'])
          if (content.type !== 'text') invalid('invalid_code_content', loc)
          text(content.text, loc, true)
        } else
          block(
            child,
            loc,
            ['bulletList', 'orderedList'].includes(item.type)
              ? 'listItem'
              : item.type === 'table'
                ? 'tableRow'
                : item.type === 'tableRow'
                  ? 'cell'
                  : 'block'
          )
      })
      if (['paragraph', 'heading', 'codeBlock'].includes(item.type)) {
        const runs: Data[] = []
        for (const child of children as Data[]) {
          const previous = runs.at(-1)
          if (
            child.type === 'text' &&
            previous?.type === 'text' &&
            stableJson(child.marks ?? []) === stableJson(previous.marks ?? [])
          )
            previous.text += child.text
          else runs.push(child)
        }
        item.content = runs
      }
      if (item.type === 'table') table(children, at)
    }
    list(root.content, '$.document.content').forEach((item, i) =>
      block(item, `$.document.content[${i}]`)
    )
    return freezeNoteValue({
      kind: 'editable',
      raw,
      body: body as unknown as NoteBody,
      blockIds: [...ids],
      references
    })
  } catch (error) {
    if (!(error instanceof NoteFormatError)) throw error
    return freezeNoteValue({
      kind: error.unsupported ? 'read_only' : 'invalid',
      raw,
      issue: { code: error.code, location: error.location }
    })
  }
}

function stableJson(value: unknown): string {
  const ordered = (value: any): any =>
    Array.isArray(value)
      ? value.map(ordered)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, ordered(value[key])])
          )
        : value
  return JSON.stringify(ordered(value))
}

export function noteReferenceKey(use: NoteReferenceUse): string {
  return stableJson([use.usage, use.useId, use.reference])
}
