import type { BoardOp, BoardRecord, PointerEvent } from '../shared/protocol.ts'
import type { IdMap } from './ids.ts'
import { analyzeStrokes, pathText, readPath, type StrokeInfo } from './strokes.ts'

export interface Word {
  start: number // ms
  end: number
  text: string
}

const r = (n: number | undefined) => Math.round(n ?? 0)
const q = (s: string) => JSON.stringify(s.length > 200 ? s.slice(0, 200) + '…' : s)

const TYPE_NAMES: Record<string, string> = {
  note: 'sticky note',
  draw: 'freehand stroke',
  highlight: 'highlighter stroke',
}

const isFreehand = (rec: BoardRecord) => rec.type === 'draw' || rec.type === 'highlight'

function strokeInfo(rec: BoardRecord, board: Map<string, BoardRecord>, ids: IdMap): StrokeInfo | undefined {
  if (!rec._pts?.length) return undefined
  if (board.get(rec.id) === rec) return analyzeStrokes(board, ids).get(rec.id)
  // A stroke that is no longer on the board (or an older version of it): read it against the board as it is.
  return analyzeStrokes(new Map([...board, [rec.id, rec]]), ids).get(rec.id)
}

function arrowStyle(p: Record<string, any>): string[] {
  const out: string[] = []
  if (p.kind === 'elbow') out.push('elbow')
  if (p.bend) out.push(`bend ${Math.round(p.bend)}`)
  const s = p.arrowheadStart ?? 'none', e = p.arrowheadEnd ?? 'arrow'
  if (s !== 'none' || e !== 'arrow') out.push(`heads ${s}/${e}`)
  return out
}

function where(rec: BoardRecord): string {
  const b = rec._b
  if (!b) return `at (${r(rec.x)},${r(rec.y)})`
  return `at (${r(b.x)},${r(b.y)}) ${r(b.w)}×${r(b.h)}`
}

function arrowEnds(rec: BoardRecord, board: Map<string, BoardRecord>, ids: IdMap): [string, string] {
  let start = `(${r((rec.x ?? 0) + (rec.props.start?.x ?? 0))},${r((rec.y ?? 0) + (rec.props.start?.y ?? 0))})`
  let end = `(${r((rec.x ?? 0) + (rec.props.end?.x ?? 0))},${r((rec.y ?? 0) + (rec.props.end?.y ?? 0))})`
  for (const b of board.values()) {
    if (b.typeName !== 'binding' || b.fromId !== rec.id) continue
    if (b.props.terminal === 'start') start = ids.short(b.toId!)
    else end = ids.short(b.toId!)
  }
  return [start, end]
}

/**
 * One line for one shape, e.g. `s1 rectangle "API" at (120,80) 200×100 blue`.
 * With `withPath`, a freehand stroke also gets its path.
 */
export function describeShape(rec: BoardRecord, board: Map<string, BoardRecord>, ids: IdMap, withPath = false): string {
  const id = ids.short(rec.id)
  const p = rec.props
  const text = rec._text ? ` ${q(rec._text)}` : ''
  const parts: string[] = []

  switch (rec.type) {
    case 'arrow': {
      const [a, b] = arrowEnds(rec, board, ids)
      parts.push(`${id} arrow ${a} → ${b}${text}`, ...arrowStyle(p))
      break
    }
    case 'line': {
      const n = Object.keys(p.points ?? {}).length
      parts.push(`${id} ${p.spline === 'cubic' ? 'smooth line' : 'line'} (${n} points)${text} ${where(rec)}`)
      break
    }
    case 'draw':
    case 'highlight': {
      const info = strokeInfo(rec, board, ids)
      const pen = rec.type === 'draw' ? 'freehand' : 'highlighter'
      if (info?.partOf) parts.push(`${id} ${pen} stroke: ${info.kind} of ${info.partOf} ${where(rec)}`)
      else if (info) parts.push(`${id} ${pen} ${info.kind}${info.relations.length ? ' ' + info.relations.join(', ') : ''} ${where(rec)}`)
      else parts.push(`${id} ${pen} stroke ${where(rec)}`)
      if (withPath && rec._pts && !info?.partOf) parts.push(`path ${pathText(rec)}`)
      break
    }
    case 'geo':
      parts.push(`${id} ${p.geo}${text} ${where(rec)}`)
      break
    default:
      parts.push(`${id} ${TYPE_NAMES[rec.type] ?? rec.type}${text} ${where(rec)}`)
  }

  if (p.color && p.color !== 'black') parts.push(p.color)
  if (p.fill && p.fill !== 'none') parts.push(`fill=${p.fill}`)
  if (p.dash && (p.dash === 'dashed' || p.dash === 'dotted')) parts.push(p.dash)
  if (rec.rotation) parts.push(`rotated ${r((rec.rotation * 180) / Math.PI)}°`)
  if (rec.parentId?.startsWith('shape:')) parts.push(`in ${ids.short(rec.parentId)}`)
  return parts.join(', ')
}

function describeBinding(rec: BoardRecord, ids: IdMap, verb: 'attached to' | 'detached from'): string {
  return `${ids.short(rec.fromId!)} ${rec.props.terminal} ${verb} ${ids.short(rec.toId!)}`
}

/** What changed between two versions of the same shape. */
function describeChange(before: BoardRecord, after: BoardRecord, board: Map<string, BoardRecord>, ids: IdMap): string | null {
  const id = ids.short(after.id)
  const out: string[] = []
  const b0 = before._b, b1 = after._b
  if (after.type === 'arrow') {
    const [a0, e0] = arrowEnds(before, board, ids)
    const [a1, e1] = arrowEnds(after, board, ids)
    if (a0 !== a1 || e0 !== e1) out.push(`now ${a1} → ${e1}`)
  } else if (b0 && b1) {
    if (isFreehand(after) && (r(b0.w) !== r(b1.w) || r(b0.h) !== r(b1.h))) {
    // A stroke still being drawn when the gesture split, or an edited stroke: describe it whole.
    return `~ ${describeShape(after, board, ids)} (changed)`
  } else if (r(b0.w) !== r(b1.w) || r(b0.h) !== r(b1.h)) out.push(`resized to ${r(b1.w)}×${r(b1.h)} at (${r(b1.x)},${r(b1.y)})`)
    else if (r(b0.x) !== r(b1.x) || r(b0.y) !== r(b1.y)) out.push(`moved to (${r(b1.x)},${r(b1.y)})`)
  }
  if ((before._text ?? '') !== (after._text ?? '')) out.push(`text ${q(before._text ?? '')} → ${q(after._text ?? '')}`)
  for (const k of ['geo', 'color', 'fill', 'dash', 'size']) {
    if (before.props[k] !== after.props[k] && after.props[k] !== undefined) out.push(`${k} → ${after.props[k]}`)
  }
  if ((before.rotation ?? 0) !== (after.rotation ?? 0)) out.push(`rotated ${r(((after.rotation ?? 0) * 180) / Math.PI)}°`)
  if (before.parentId !== after.parentId) {
    out.push(after.parentId?.startsWith('shape:') ? `moved into ${ids.short(after.parentId)}` : 'moved out of its parent')
  }
  if (!out.length) return null
  return `~ ${id} ${TYPE_NAMES[after.type] ?? (after.type === 'geo' ? after.props.geo : after.type)} ${out.join(', ')}`
}

function describeRemoved(rec: BoardRecord, ids: IdMap): string {
  const kind = rec.type === 'geo' ? rec.props.geo : (TYPE_NAMES[rec.type] ?? rec.type)
  return `- ${ids.short(rec.id)} ${kind}${rec._text ? ' ' + q(rec._text) : ''} deleted`
}

/** Arrows added or removed in this turn already describe their own bindings. */
function arrowsTouched(ops: BoardOp[]): Set<string> {
  return new Set(ops.filter((o) => o.kind !== 'update' && (o.after ?? o.before)?.type === 'arrow').map((o) => o.id))
}

function describeOp(op: BoardOp, board: Map<string, BoardRecord>, ids: IdMap, skipArrows: Set<string>, withPath = false): string | null {
  const rec = (op.after ?? op.before)!
  if (rec.typeName === 'binding') {
    if (skipArrows.has(rec.fromId!)) return null
    if (op.kind === 'add') return `~ ${describeBinding(rec, ids, 'attached to')}`
    if (op.kind === 'remove') return `~ ${describeBinding(rec, ids, 'detached from')}`
    return null
  }
  if (op.kind === 'add') return `+ ${describeShape(board.get(op.id) ?? op.after!, board, ids, withPath)}`
  if (op.kind === 'remove') return describeRemoved(op.before!, ids)
  return describeChange(op.before!, op.after!, board, ids)
}

const fmtT = (ms: number) => {
  const s = ms / 1000
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
}

/** A shape in a few words: `s7 database "Orders DB"`. */
function shapeName(rec: BoardRecord, ids: IdMap): string {
  const kind = rec.type === 'geo' ? rec.props.geo : (TYPE_NAMES[rec.type] ?? rec.type)
  return `${ids.short(rec.id)} ${kind}${rec._text ? ' ' + q(rec._text) : ''}`
}

/** One pointer event as a timeline line. */
function describePointer(ev: PointerEvent, board: Map<string, BoardRecord>, ids: IdMap): string {
  if (ev.kind === 'laser') {
    const info = readPath(ev.pts, board, ids)
    const rel = info.relations.length ? ' ' + info.relations.join(', ') : ''
    return `⌁ laser ${info.kind}${rel}, path ${pathText({ _pts: ev.pts } as BoardRecord)}`
  }
  const hit = ev.target ? board.get(ev.target) : undefined
  if (hit) return `☞ points at ${shapeName(hit, ids)}`
  // Nothing under the pointer: name the closest shape, if one is close.
  let best: { rec: BoardRecord; d: number } | undefined
  for (const rec of board.values()) {
    const b = rec._b
    if (rec.typeName !== 'shape' || !b || rec.type === 'frame') continue
    const d = Math.hypot(Math.max(b.x - ev.x, ev.x - (b.x + b.w), 0), Math.max(b.y - ev.y, ev.y - (b.y + b.h), 0))
    if (d < 100 && (!best || d < best.d)) best = { rec, d }
  }
  return best ? `☞ points at (${ev.x},${ev.y}), near ${shapeName(best.rec, ids)}` : `☞ points at empty space (${ev.x},${ev.y})`
}

/** Interleave speech, drawing and pointing into one timeline. */
export function timeline(words: Word[], ops: BoardOp[], board: Map<string, BoardRecord>, ids: IdMap, pointer: PointerEvent[] = []): string {
  const skip = arrowsTouched(ops)
  type Ev = { t: number; word?: Word; line?: string; span?: string }
  const evs: Ev[] = [
    ...words.map((w) => ({ t: w.start, word: w })),
    ...ops.flatMap((op) => {
      const line = describeOp(op, board, ids, skip)
      if (!line) return []
      // Show how long a gesture took when it took a while (a stroke drawn slowly, a long drag).
      const span = op.tEnd !== undefined && op.tEnd - op.t > 400 ? `–${fmtT(op.tEnd)}` : ''
      return [{ t: op.t, line, span }]
    }),
    ...pointer.map((ev) => ({
      t: ev.t,
      line: describePointer(ev, board, ids),
      span: ev.kind === 'laser' && ev.tEnd - ev.t > 400 ? `–${fmtT(ev.tEnd)}` : '',
    })),
  ].sort((a, b) => a.t - b.t)

  const lines: string[] = []
  let phrase: Word[] = []
  const flush = () => {
    if (!phrase.length) return
    const text = phrase.map((w) => w.text).join('').replace(/\s+/g, ' ').trim()
    if (text) lines.push(`${fmtT(phrase[0].start)} ${q(text)}`)
    phrase = []
  }
  for (const ev of evs) {
    if (ev.word) {
      const last = phrase[phrase.length - 1]
      if (last && (ev.word.start - last.end > 1200 || phrase.length >= 25)) flush()
      phrase.push(ev.word)
    } else {
      flush()
      lines.push(`${fmtT(ev.t)}${ev.span ?? ''}   ${ev.line}`)
    }
  }
  flush()
  return lines.join('\n')
}

/** Fold all ops of the turn into one change per record: the net diff. */
export function netDiff(ops: BoardOp[], board: Map<string, BoardRecord>, ids: IdMap): string {
  const byId = new Map<string, BoardOp[]>()
  for (const op of ops) byId.set(op.id, [...(byId.get(op.id) ?? []), op])

  const folded: BoardOp[] = []
  for (const [id, list] of byId) {
    const first = list[0], last = list[list.length - 1]
    const before = first.kind === 'add' ? undefined : first.before
    const after = last.kind === 'remove' ? undefined : last.after
    if (!before && after) folded.push({ t: first.t, kind: 'add', id, after })
    else if (before && !after) folded.push({ t: first.t, kind: 'remove', id, before })
    else if (before && after) folded.push({ t: first.t, kind: 'update', id, before, after })
  }
  const skip = arrowsTouched(folded)
  const lines = folded.map((op) => describeOp(op, board, ids, skip, true)).filter(Boolean)
  return lines.length ? lines.join('\n') : '(no net change)'
}

/** The whole board, in reading order (top to bottom, left to right), arrows last. */
export function describeBoard(board: Map<string, BoardRecord>, ids: IdMap): string {
  const shapes = [...board.values()].filter((x) => x.typeName === 'shape')
  if (!shapes.length) return '(the board is empty)'
  const key = (s: BoardRecord) => [s.type === 'arrow' ? 1 : 0, Math.round((s._b?.y ?? 0) / 40), s._b?.x ?? 0]
  shapes.sort((a, b) => {
    const ka = key(a), kb = key(b)
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2]
  })
  return shapes.map((s) => describeShape(s, board, ids, true)).join('\n')
}
