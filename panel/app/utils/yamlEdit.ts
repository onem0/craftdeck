// Structured editing of YAML text for the visual YAML editor.
//
// Every edit takes the file text and returns new text in which only the edited spot has changed: values are
// replaced on the token level (yaml's CST), list items and keys are inserted or cut out as text. Comments, blank
// lines, quoting and indentation of everything else stay byte for byte. Each result is parsed again and compared
// with what the change should produce; if a hand-made edit does not give exactly that, the file is written by the
// yaml library instead (correct, but the whole file may be reformatted – `reformatted` is set then).
//
// Values are read like SnakeYAML reads them (Paper, Bukkit and most plugins): YAML 1.1, where yes/no/on/off are
// booleans – but, unlike the YAML 1.1 spec, y/n are not.
import { Composer, CST, Parser, isAlias, isMap, isScalar, isSeq, parseDocument, stringify, Scalar } from 'yaml'
import type { Document, Node, Pair, YAMLMap, YAMLSeq } from 'yaml'

export type YKey = string | number | boolean | null
export type YPath = (YKey)[]
export type YScalar = string | number | boolean | null
export type NewValue = YScalar | 'list' | 'section'

export interface YNode {
  id: string
  path: YPath
  label: string
  kind: 'map' | 'seq' | 'scalar' | 'alias'
  comment: string
  // scalars
  type?: 'string' | 'number' | 'bool' | 'null'
  value?: YScalar
  source?: string
  multiline?: boolean
  // collections
  children?: YNode[]
  flow?: boolean
  /** number of scalar values below (shown on collapsed sections) */
  leaves: number
  readonly?: boolean
}

export interface Parsed { doc: Document.Parsed | null; tokens: CST.Token[]; error: string; line?: number }
export interface EditResult { text: string; reformatted: boolean }

const SNAKE_TRUE = /^(?:yes|Yes|YES|true|True|TRUE|on|On|ON)$/
const SNAKE_FALSE = /^(?:no|No|NO|false|False|FALSE|off|Off|OFF)$/
function snakeBool (value: boolean) {
  const test = value ? SNAKE_TRUE : SNAKE_FALSE
  return {
    identify: (v: unknown) => v === value,
    default: true,
    tag: 'tag:yaml.org,2002:bool',
    test,
    resolve: () => new Scalar(value),
    stringify: ({ source }: { source?: string }) => source && test.test(source) ? source : String(value)
  }
}
/** YAML 1.1 as SnakeYAML reads it. */
const SCHEMA = {
  version: '1.1' as const,
  customTags: (tags: any[]) => [...tags.filter(t => t.tag !== 'tag:yaml.org,2002:bool'), snakeBool(true), snakeBool(false)]
}
const PARSE = { ...SCHEMA, keepSourceTokens: true, prettyErrors: false }

export function parseYaml (text: string): Parsed {
  const tokens = [...new Parser().parse(text)]
  const docs = [...new Composer(PARSE).compose(tokens, true, text.length)]
  if (docs.length > 1) return { doc: null, tokens, error: 'multi-document' }
  const doc = docs[0]!
  if (doc.errors.length) {
    const e = doc.errors[0]!
    const line = text.slice(0, e.pos[0]).split('\n').length
    return { doc: null, tokens, error: e.message.split('\n')[0]!, line }
  }
  return { doc, tokens, error: '' }
}

// ---------------------------------------------------------------- tree for the UI

const pathId = (p: YPath) => JSON.stringify(p)

/** Comment text for display: without box drawings ("+------+", "| text |") and lines of only decoration. */
function commentOf (...parts: (string | null | undefined)[]): string {
  const lines = parts.filter(Boolean).join('\n').split('\n')
    .map(l => l.replace(/^ /, '').replace(/^\|\s?/, '').replace(/\s*(\||#)\s*$/, '').trimEnd())
    .filter(l => !l.trim() || /[\p{L}\p{N}]/u.test(l))
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function scalarType (v: unknown): YNode['type'] {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'boolean') return 'bool'
  if (typeof v === 'number' || typeof v === 'bigint') return 'number'
  return 'string'
}

function build (node: Node | null, path: YPath, label: string, comment: string): YNode {
  const id = pathId(path)
  if (isMap(node)) {
    const children: YNode[] = []
    node.items.forEach((pair: Pair, i) => {
      const k = pair.key
      const keyOk = k === null || (isScalar(k) && (k.value === null || ['string', 'number', 'boolean'].includes(typeof k.value)))
      const keyVal: YKey = isScalar(k) ? (k.value as YKey) : null
      const kLabel = keyOk ? String(keyVal ?? '~') : `[complex key ${i + 1}]`
      // comments above the first key of a nested map end up on the map itself
      const before = i === 0 ? commentOf(node.commentBefore, (k as any)?.commentBefore) : commentOf((k as any)?.commentBefore)
      const child = build(pair.value as Node | null, [...path, keyVal], kLabel, commentOf(before, isScalar(pair.value) || isAlias(pair.value) ? (pair.value as any).comment : null))
      if (!keyOk) child.readonly = true
      children.push(child)
    })
    return { id, path, label, kind: 'map', comment, children, flow: !!node.flow, leaves: children.reduce((n, c) => n + c.leaves, 0) }
  }
  if (isSeq(node)) {
    const children = node.items.map((it, i) => {
      const n = it as Node | null
      const before = i === 0 ? commentOf(node.commentBefore, (n as any)?.commentBefore) : commentOf((n as any)?.commentBefore)
      return build(n, [...path, i], `${i + 1}`, commentOf(before, isScalar(n) || isAlias(n) ? (n as any).comment : null))
    })
    return { id, path, label, kind: 'seq', comment, children, flow: !!node.flow, leaves: children.reduce((n, c) => n + c.leaves, 0) }
  }
  if (isAlias(node)) return { id, path, label, kind: 'alias', comment, value: `*${node.source}`, readonly: true, leaves: 1 }
  const sc = node as Scalar | null
  const v = sc?.value
  const out: YNode = { id, path, label, kind: 'scalar', comment, type: scalarType(v), leaves: 1, source: sc?.source as string | undefined }
  if (typeof v === 'bigint') out.value = Number(v)
  else if (v instanceof Date) { out.value = (sc as any).source ?? v.toISOString(); out.type = 'string'; out.readonly = true }
  else if (v !== null && typeof v === 'object') { out.value = JSON.stringify(v); out.readonly = true }
  else out.value = (v ?? null) as YScalar
  // tagged values (!!binary, custom tags) are shown but not edited
  if (sc?.tag && !/^tag:yaml\.org,2002:(str|int|float|bool|null)$/.test(sc.tag)) out.readonly = true
  out.multiline = typeof out.value === 'string' && (out.value.includes('\n') || sc?.type === 'BLOCK_LITERAL' || sc?.type === 'BLOCK_FOLDED')
  return out
}

/** The document as a tree; null for an empty document (no content). */
export function yamlTree (doc: Document.Parsed): YNode | null {
  if (doc.contents === null) return null
  return build(doc.contents as Node, [], '', '')
}

/** The comment at the top of the file. */
export function yamlHeader (doc: Document.Parsed): string {
  return commentOf(doc.commentBefore)
}

// ---------------------------------------------------------------- navigation

interface Found { node: Node | null; parent: YAMLMap | YAMLSeq | null; index: number }

function find (doc: Document, path: YPath): Found | null {
  let node: Node | null = doc.contents as Node | null
  let parent: YAMLMap | YAMLSeq | null = null
  let index = -1
  for (const seg of path) {
    if (isMap(node)) {
      const i = node.items.findIndex(p => (p.key === null && seg === null) || (isScalar(p.key) && p.key.value === seg))
      if (i < 0) return null
      parent = node; index = i; node = node.items[i]!.value as Node | null
    } else if (isSeq(node)) {
      if (typeof seg !== 'number' || seg < 0 || seg >= node.items.length) return null
      parent = node; index = seg; node = node.items[seg] as Node | null
    } else return null
  }
  return { node, parent, index }
}

/** The scalar style of a value in the given text (used to keep the style of the saved file while typing). */
export function yamlStyleAt (doc: Document | null, path: YPath): { type?: Scalar.Type; source?: string } {
  if (!doc) return {}
  const f = find(doc, path)
  return f && isScalar(f.node) ? { type: f.node.type, source: f.node.source as string | undefined } : {}
}

// ---------------------------------------------------------------- helpers on the token level

const tokStr = (t: CST.Token | CST.SourceToken) => CST.stringify(t as CST.Token)
const tokEnd = (t: CST.Token | CST.SourceToken) => t.offset + tokStr(t).length
const lineStart = (text: string, pos: number) => text.lastIndexOf('\n', pos - 1) + 1
const onlySpaceBefore = (text: string, pos: number) => text.slice(lineStart(text, pos), pos).trim() === ''
const column = (text: string, pos: number) => pos - lineStart(text, pos)

type Item = CST.CollectionItem

function srcItems (coll: YAMLMap | YAMLSeq): Item[] | null {
  const t = (coll as any).srcToken as CST.Token | undefined
  if (!t || (t.type !== 'block-map' && t.type !== 'block-seq')) return null
  return t.items
}

/** The CST item of entry `index` of a block collection. */
function srcItem (coll: YAMLMap | YAMLSeq, index: number): Item | null {
  const items = srcItems(coll)
  if (!items) return null
  if (isMap(coll)) {
    const key = (coll.items[index]?.key as any)?.srcToken
    return key ? items.find(it => it.key === key) ?? null : null
  }
  const real = items.filter(it => it.start.some(t => t.type === 'seq-item-ind'))
  return real[index] ?? null
}

/**
 * Offset right after the last real content of a token (not after trailing comments or blank lines: the parser
 * puts comment lines that belong to the next key at the end of the collection before it).
 */
function contentEnd (t: CST.Token | null | undefined): number | null {
  if (!t) return null
  switch (t.type) {
    case 'scalar': case 'single-quoted-scalar': case 'double-quoted-scalar': case 'alias':
      return t.offset + t.source.length
    case 'block-scalar':
      return tokEnd(t)
    case 'flow-collection': {
      const close = t.end.find(x => x.type === 'flow-seq-end' || x.type === 'flow-map-end')
      return close ? close.offset + 1 : tokEnd(t)
    }
    case 'block-map': case 'block-seq':
      for (let i = t.items.length - 1; i >= 0; i--) {
        const e = itemContentEnd(t.items[i]!)
        if (e !== null) return e
      }
      return null
    default:
      return null
  }
}

function itemContentEnd (it: Item): number | null {
  const v = contentEnd(it.value)
  if (v !== null) return v
  const ind = it.sep?.find(x => x.type === 'map-value-ind')
  if (ind) return ind.offset + 1
  const k = contentEnd(it.key)
  if (k !== null) return k
  const dash = it.start.find(x => x.type === 'seq-item-ind')
  return dash ? dash.offset + 1 : null
}

/** End of the line pos is on (after its newline; an inline comment belongs to the line). */
function lineEndAfter (text: string, pos: number): number {
  if (pos > 0 && text[pos - 1] === '\n') return pos
  const nl = text.indexOf('\n', pos)
  return nl < 0 ? text.length : nl + 1
}

/** Where the text of an item ends (after the newline of its last content line). */
function itemEnd (text: string, it: Item): number {
  const e = itemContentEnd(it)
  return e === null ? 0 : lineEndAfter(text, e)
}

/** Offset of the indicator or key of an item ("-" or the key). */
function itemHead (it: Item): number {
  const ind = it.start.find(t => t.type === 'seq-item-ind' || t.type === 'explicit-key-ind')
  return ind ? ind.offset : (it.key ?? it.value)!.offset
}

/**
 * Start of the line of pos, including the comment lines directly above it that are indented like it
 * (its documentation). A blank line ends the block.
 */
function lineStartWithComments (text: string, pos: number): number {
  const col = column(text, pos)
  let start = lineStart(text, pos)
  while (start > 0) {
    const prev = lineStart(text, start - 1)
    const line = text.slice(prev, start).replace(/\r?\n$/, '')
    if (!line.trimStart().startsWith('#') || line.length - line.trimStart().length !== col) break
    start = prev
  }
  return start
}

const eolOf = (text: string) => text.includes('\r\n') ? '\r\n' : '\n'

function splice (text: string, from: number, to: number, insert: string): string {
  return text.slice(0, from) + insert + text.slice(to)
}

// ---------------------------------------------------------------- scalars as text

/** Would this string, written without quotes, be read as something else (YAML 1.1 or 1.2)? */
export function yamlPlainAmbiguous (s: string): boolean {
  if (s === '' || s !== s.trim()) return true
  for (const opts of [SCHEMA, { version: '1.2' as const }]) {
    try { if (parseDocument(s, opts).toJS() !== s) return true } catch { return true }
  }
  return false
}

/** A scalar written for a new line (`key: <here>` or `- <here>`). */
function scalarText (v: YScalar): string {
  if (v === null) return 'null'
  if (typeof v !== 'string') return String(v)
  const s = stringify(v, { ...SCHEMA, lineWidth: 0 }).trimEnd()
  return /^["'|>]/.test(s) || !yamlPlainAmbiguous(v) ? s : JSON.stringify(v)
}

function keyText (k: string): string {
  const s = scalarText(k)
  return s.startsWith('|') || s.startsWith('>') ? JSON.stringify(k) : s
}

function newValueText (v: NewValue): string {
  if (v === 'list') return '[]'
  if (v === 'section') return '{}'
  return scalarText(v)
}

function newValueNode (v: NewValue): unknown {
  return v === 'list' ? [] : v === 'section' ? {} : v
}

// ---------------------------------------------------------------- verification and fallback

const json = (doc: Document) => JSON.stringify(doc.toJS({ maxAliasCount: -1 }))

function reparse (text: string): Document.Parsed | null {
  const p = parseYaml(text)
  return p.doc
}

/** Options for writing a whole file in the style of the given text. */
export function yamlFileStyle (text: string): { indent: number; indentSeq: boolean } {
  const counts = new Map<number, number>()
  let indentSeq: boolean | null = null
  const lines = text.split('\n')
  let prevIndent = 0
  let prevIsKey = false
  for (const l of lines) {
    if (!l.trim() || l.trimStart().startsWith('#')) continue
    const ind = l.length - l.trimStart().length
    if (ind > prevIndent && !l.trimStart().startsWith('- ')) counts.set(ind - prevIndent, (counts.get(ind - prevIndent) || 0) + 1)
    if (prevIsKey && indentSeq === null && l.trimStart().startsWith('-')) indentSeq = ind > prevIndent
    prevIsKey = /:\s*(#.*)?$/.test(l)
    prevIndent = ind
  }
  const indent = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 2
  return { indent: Math.min(Math.max(indent, 1), 8), indentSeq: indentSeq ?? true }
}

function viaLibrary (text: string, change: (doc: Document) => void): EditResult {
  const doc = parseDocument(text, SCHEMA)
  change(doc)
  const { indent, indentSeq } = yamlFileStyle(text)
  return { text: doc.toString({ indent, indentSeq, lineWidth: 0, minContentWidth: 0 }), reformatted: true }
}

/** Accepts the hand-made text if it means exactly what the library change means, else uses the library. */
function settle (text: string, candidate: string | null, change: (doc: Document) => void, parsed?: Document | null): EditResult {
  const want = parseDocument(text, SCHEMA)
  change(want)
  if (candidate !== null) {
    const got = parsed ?? reparse(candidate)
    if (got && json(got) === json(want)) return { text: candidate, reformatted: false }
  }
  return viaLibrary(text, change)
}

function must (doc: Document | null, path: YPath): Found {
  if (!doc) throw new Error('The YAML cannot be read')
  const f = find(doc, path)
  if (!f) throw new Error('Entry not found: ' + path.join('.'))
  return f
}

// ---------------------------------------------------------------- edits

const FLOW_SCALARS = new Set(['scalar', 'single-quoted-scalar', 'double-quoted-scalar'])

/** Writes a string into a scalar token. Quoted strings on one line are written directly (no line folding). */
function writeScalar (tok: CST.Token, src: string, type: Scalar.Type | undefined, ctx: { afterKey: boolean; inFlow: boolean }): void {
  if (FLOW_SCALARS.has(tok.type) && type === 'QUOTE_DOUBLE') {
    Object.assign(tok, { type: 'double-quoted-scalar', source: JSON.stringify(src) })
  } else if (FLOW_SCALARS.has(tok.type) && type === 'QUOTE_SINGLE' && !src.includes('\n')) {
    Object.assign(tok, { type: 'single-quoted-scalar', source: `'${src.replace(/'/g, "''")}'` })
  } else {
    CST.setScalarValue(tok, src, { type, ...ctx })
  }
}

/**
 * Sets a scalar value. `style` is the style of this value in the saved file: a string that was written without
 * quotes stays without quotes (when possible), a number keeps a ".0" for a whole number when it had one.
 * For numbers `numberSource` may give the exact text (e.g. "20.0").
 */
export function yamlSetValue (text: string, path: YPath, value: YScalar, opts: { style?: { type?: Scalar.Type; source?: string }; numberSource?: string } = {}): EditResult {
  const first = parseYaml(text)
  const f = must(first.doc, path)
  if (!isScalar(f.node) && f.node !== null) throw new Error('Not a single value')
  const change = (doc: Document) => {
    const g = find(doc, path)!
    if (isScalar(g.node)) {
      g.node.value = value
      if (typeof value === 'string' && g.node.type === 'PLAIN' && yamlPlainAmbiguous(value)) g.node.type = 'QUOTE_DOUBLE'
      if (typeof value !== 'string') g.node.type = 'PLAIN'
    } else doc.setIn(path, value)
  }

  let src: string
  const types: (Scalar.Type | undefined)[] = []
  if (typeof value === 'string') {
    src = value
    const node = isScalar(f.node) ? f.node : null
    const wasString = typeof node?.value === 'string'
    let pref: Scalar.Type | undefined = wasString ? (opts.style?.type ?? node!.type ?? 'PLAIN') : 'PLAIN'
    if (pref === 'PLAIN' && (yamlPlainAmbiguous(value) || value.includes('\n'))) pref = value.includes('\n') ? undefined : 'QUOTE_SINGLE'
    types.push(pref, 'QUOTE_SINGLE', 'QUOTE_DOUBLE')
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Not a number')
    src = opts.numberSource?.trim() || String(value)
    const old = opts.style?.source ?? (isScalar(f.node) ? f.node.source as string | undefined : undefined)
    if (old && /^[-+]?\d*\.\d+(e[-+]?\d+)?$/i.test(old) && /^[-+]?\d+$/.test(src)) src += '.0'
    types.push('PLAIN')
  } else if (typeof value === 'boolean') {
    // yes/no and on/off stay in their style
    const old = opts.style?.source ?? (isScalar(f.node) ? f.node.source as string | undefined : undefined) ?? ''
    const pair = /^(yes|no)$/i.test(old) ? ['yes', 'no'] : /^(on|off)$/i.test(old) ? ['on', 'off'] : null
    src = String(value)
    if (pair) {
      const w = value ? pair[0]! : pair[1]!
      src = old === old.toUpperCase() ? w.toUpperCase() : old[0] === old[0]!.toUpperCase() ? w[0]!.toUpperCase() + w.slice(1) : w
    }
    types.push('PLAIN')
  } else {
    const old = opts.style?.source
    src = old === '~' || old === 'null' || old === 'Null' || old === 'NULL' ? old : 'null'
    types.push('PLAIN')
  }

  // an empty value ("key:" / "-") has no token: write the value right after the indicator
  if (!isScalar(f.node) || !(f.node as any).srcToken) {
    let candidate: string | null = null
    const it = f.parent && !f.parent.flow ? srcItem(f.parent, f.index) : null
    const ind = it && !it.value ? (it.sep?.find(t => t.type === 'map-value-ind') ?? it.start.find(t => t.type === 'seq-item-ind')) : null
    if (ind) candidate = splice(text, ind.offset + 1, ind.offset + 1, ' ' + (typeof value === 'string' ? scalarText(value) : src))
    return settle(text, candidate, change)
  }

  for (const [i, type] of types.entries()) {
    const p = i === 0 ? first : parseYaml(text)
    const g = find(p.doc!, path)!
    try {
      writeScalar((g.node as any).srcToken, src, type, { afterKey: isMap(g.parent), inFlow: !!(g.parent as any)?.flow })
    } catch { continue }
    const candidate = p.tokens.map(t => tokStr(t)).join('')
    const got = reparse(candidate)
    if (!got) continue
    const h = find(got, path)
    const v = h && isScalar(h.node) ? h.node.value : undefined
    const same = typeof value === 'number' ? (typeof v === 'number' || typeof v === 'bigint') && Number(v) === value : v === value
    if (same) return settle(text, candidate, change, got)
  }
  return settle(text, null, change)
}

/** Removes a map entry or a list item (with the comment lines directly above it). */
export function yamlRemove (text: string, path: YPath): EditResult {
  if (!path.length) throw new Error('The root cannot be removed')
  const { doc } = parseYaml(text)
  const f = must(doc, path)
  const change = (d: Document) => { d.deleteIn(path) }
  const coll = f.parent!
  let candidate: string | null = null
  if (coll.flow || !srcItems(coll)) {
    candidate = rewriteFlow(text, coll, (js: any) => { if (Array.isArray(js)) js.splice(f.index, 1); else delete js[String(path[path.length - 1])] })
  } else if (coll.items.length === 1) {
    candidate = emptyCollection(text, doc!, path.slice(0, -1), coll)
  } else {
    const it = srcItem(coll, f.index)
    if (it) {
      const head = itemHead(it)
      const end = itemEnd(text, it)
      if (onlySpaceBefore(text, head)) {
        candidate = splice(text, lineStartWithComments(text, head), end, '')
      } else {
        // first key right after "- ": the next key moves up to its place
        let to = end
        while (text[to] === ' ' || text[to] === '\t') to++
        candidate = splice(text, head, to, '')
      }
    }
  }
  return settle(text, candidate, change)
}

/** Replaces a block collection that loses its last entry by [] / {}. */
function emptyCollection (text: string, doc: Document, parentPath: YPath, coll: YAMLMap | YAMLSeq): string | null {
  const tok = (coll as any).srcToken as CST.Token | undefined
  const last = contentEnd(tok)
  if (!tok || last === null) return null
  const end = lineEndAfter(text, last)
  const empty = isMap(coll) ? '{}' : '[]'
  const nl = text[end - 1] === '\n' ? eolOf(text) : ''
  if (!parentPath.length) return splice(text, tok.offset, end, empty + nl)
  const container = find(doc, parentPath.slice(0, -1))?.node
  if (!container || !(isMap(container) || isSeq(container))) return null
  const it = srcItem(container, find(doc, parentPath)!.index)
  const ind = it ? (it.sep?.find(t => t.type === 'map-value-ind') ?? it.start.find(t => t.type === 'seq-item-ind')) : null
  if (!ind) return null
  return splice(text, ind.offset + 1, end, ' ' + empty + nl)
}

/** Writes a flow collection ([a, b] / {a: 1}) anew after changing its value. */
function rewriteFlow (text: string, coll: YAMLMap | YAMLSeq, change: (js: any) => void): string | null {
  const tok = (coll as any).srcToken as CST.FlowCollection | undefined
  if (!tok || tok.type !== 'flow-collection') return null
  const close = tok.end.find(t => t.type === 'flow-seq-end' || t.type === 'flow-map-end')
  if (!close) return null
  const js = coll.toJSON()
  change(js)
  const out = stringify(js, { ...SCHEMA, collectionStyle: 'flow', lineWidth: 0 }).trimEnd()
  return splice(text, tok.offset, close.offset + 1, out)
}

/** Appends a list item: a value, or (value undefined) a copy of the last item. */
export function yamlAppend (text: string, path: YPath, value?: YScalar): EditResult {
  const { doc } = parseYaml(text)
  const f = must(doc, path)
  const seq = f.node
  if (!isSeq(seq)) throw new Error('Not a list')
  const last = seq.items[seq.items.length - 1] as Node | undefined
  if (value === undefined && last === undefined) value = ''
  const lastJs = last === undefined ? null : (isScalar(last) ? last.value : (last as any).toJSON?.() ?? null)
  const item = () => value === undefined ? structuredClone(lastJs) : value
  const change = (d: Document) => { (d.getIn(path, true) as YAMLSeq).items.push(d.createNode(item()) as any) }
  let candidate: string | null = null
  if (seq.flow || !srcItems(seq)) {
    candidate = rewriteFlow(text, seq, (js: any[]) => js.push(item()))
  } else {
    const it = srcItem(seq, seq.items.length - 1)
    if (it) {
      const head = itemHead(it)
      const end = itemEnd(text, it)
      const nl = eolOf(text)
      const pre = end === 0 || text[end - 1] === '\n' ? '' : nl
      if (value === undefined) {
        if (onlySpaceBefore(text, head)) {
          const chunk = text.slice(lineStart(text, head), end)
          candidate = splice(text, end, end, pre + chunk + (chunk.endsWith('\n') ? '' : nl))
        }
      } else {
        candidate = splice(text, end, end, pre + ' '.repeat(column(text, head)) + '- ' + scalarText(value) + nl)
      }
    }
  }
  return settle(text, candidate, change)
}

/** Adds a key to a map (or to the top level of the file). */
export function yamlAddKey (text: string, path: YPath, key: string, value: NewValue): EditResult {
  if (!key) throw new Error('Name required')
  const { doc } = parseYaml(text)
  if (!doc) throw new Error('The YAML cannot be read')
  const change = (d: Document) => {
    if (!path.length && d.contents === null) d.contents = d.createNode({ [key]: newValueNode(value) }) as any
    else (d.getIn(path, true) as YAMLMap).set(d.createNode(key), d.createNode(newValueNode(value)))
  }
  const nl = eolOf(text)
  if (!path.length && doc.contents === null) {
    const pre = text === '' || text.endsWith('\n') ? '' : nl
    return settle(text, text + pre + keyText(key) + ': ' + newValueText(value) + nl, change)
  }
  const map = must(doc, path).node
  if (!isMap(map)) throw new Error('Not a section')
  if (map.items.some(p => isScalar(p.key) && String(p.key.value) === key)) throw new Error(`"${key}" already exists`)
  let candidate: string | null = null
  if (map.flow || !srcItems(map)) {
    candidate = rewriteFlow(text, map, (js: any) => { js[key] = newValueNode(value) })
  } else {
    const it = srcItem(map, map.items.length - 1)
    if (it?.key) {
      const end = itemEnd(text, it)
      const pre = end === 0 || text[end - 1] === '\n' ? '' : nl
      candidate = splice(text, end, end, pre + ' '.repeat(column(text, it.key.offset)) + keyText(key) + ': ' + newValueText(value) + nl)
    }
  }
  return settle(text, candidate, change)
}
