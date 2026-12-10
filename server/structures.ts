// Sequence diagrams and record tables: two layouts that dagre does not do.

import type { ShapeSpec } from '../shared/protocol.ts'
import { COLOR, GEO, nodeSize, type NodeKind } from './layout.ts'

// ---------------------------------------------------------------- sequence diagrams

export const MESSAGE_STYLES = ['sync', 'async', 'reply'] as const

export interface Sequence {
  participants: { id: string; label: string; kind?: NodeKind; color?: string }[]
  messages: { from: string; to: string; label: string; style?: (typeof MESSAGE_STYLES)[number]; color?: string }[]
  numbered?: boolean
}

const ROW = 62
const SELF_ROW = 86

/** Participants in a row, a dashed lifeline under each, and one arrow per message, top to bottom. */
export function layoutSequence(sq: Sequence, x0: number, y0: number): { specs: ShapeSpec[]; refs: string[] } {
  const index = new Map(sq.participants.map((p, i) => [p.id, i]))
  if (index.size !== sq.participants.length) throw new Error('participant ids must be unique')
  for (const m of sq.messages) for (const e of [m.from, m.to]) if (!index.has(e)) throw new Error(`message end "${e}" is not a participant`)
  const numbered = sq.numbered ?? true
  const label = (m: Sequence['messages'][number], i: number) => (numbered ? `${i + 1}. ${m.label}` : m.label)
  const labelW = (s: string) => s.length * 11 + 70

  // Column centers: wide enough for each box, and for the longest label between two columns.
  const sizes = sq.participants.map((p) => nodeSize({ id: p.id, label: p.label, kind: p.kind }))
  const xs: number[] = []
  sq.participants.forEach((_, i) => {
    if (i === 0) return xs.push(sizes[0].w / 2)
    let x = xs[i - 1] + Math.max(200, (sizes[i - 1].w + sizes[i].w) / 2 + 60)
    sq.messages.forEach((m, k) => {
      const a = index.get(m.from)!, b = index.get(m.to)!
      if (Math.max(a, b) === i && a !== b) x = Math.max(x, xs[Math.min(a, b)] + labelW(label(m, k)))
    })
    // A self-message's label sits right of its column: keep the next column clear of it.
    sq.messages.forEach((m, k) => {
      if (m.from === m.to && index.get(m.from) === i - 1) x = Math.max(x, xs[i - 1] + 60 + labelW(label(m, k)))
    })
    xs.push(x)
  })
  const headH = Math.max(...sizes.map((s) => s.h))

  const specs: ShapeSpec[] = []
  const refs: string[] = []
  let y = y0 + headH + 50
  const rows = sq.messages.map((m) => {
    const at = y
    y += m.from === m.to ? SELF_ROW : ROW
    return at
  })
  const bottom = y + 10

  sq.participants.forEach((p, i) => {
    const { w, h } = sizes[i]
    const kind = p.kind ?? 'service'
    const cx = x0 + xs[i]
    // Lifelines first, so the boxes and arrows sit on top of them.
    // Boxes sit on one baseline (y0 + headH); the lifeline starts there.
    specs.push({ type: 'line', points: [{ x: cx, y: y0 + headH }, { x: cx, y: bottom }], smooth: false, dash: 'dashed', color: 'grey', size: 's' })
    refs.push(`${p.id}/lifeline`)
    specs.push({
      ref: p.id, type: 'geo', geo: GEO[kind], x: cx - w / 2, y: y0 + (headH - h), w, h, text: p.label,
      color: p.color ?? COLOR[kind], size: 's', valign: kind === 'user' ? 'end' : undefined,
    })
    refs.push(p.id)
  })
  sq.messages.forEach((m, k) => {
    const a = x0 + xs[index.get(m.from)!], b = x0 + xs[index.get(m.to)!], yy = rows[k]
    const style = m.style ?? 'sync'
    const common = { type: 'arrow' as const, text: label(m, k), color: m.color, size: 's', dash: style === 'reply' ? 'dashed' : undefined, end_head: style === 'sync' ? 'triangle' : 'arrow' }
    if (a === b) {
      // A message to itself: a hook out to the right and back, with its label beside it.
      const out = a + 46
      specs.push({ type: 'line', points: [{ x: a + 3, y: yy }, { x: out, y: yy }, { x: out, y: yy + 36 }], smooth: false, color: m.color, size: 's', dash: common.dash })
      refs.push(`m${k + 1}/hook`)
      specs.push({ ...common, text: undefined, from: { x: out, y: yy + 36 }, to: { x: a + 3, y: yy + 36 } })
      refs.push(`m${k + 1}`)
      specs.push({ type: 'text', x: out + 12, y: yy + 2, text: label(m, k), color: m.color, size: 's' })
      refs.push(`m${k + 1}/label`)
      return
    } else {
      const dir = Math.sign(b - a)
      specs.push({ ...common, from: { x: a + dir * 3, y: yy }, to: { x: b - dir * 3, y: yy } })
      refs.push(`m${k + 1}`)
    }
  })
  return { specs, refs }
}

// ---------------------------------------------------------------- tables

export interface Table {
  title: string
  columns?: string[]
  rows: string[][]
  color?: string
}

// A tldraw label at size s needs this much height; less, and the cell grows.
const CELL_H = 56
const MONO_W = 11 // tldraw's mono font at size s, per character

/** A frame titled `title`, holding one box per cell, so an arrow can point at one field. */
export function layoutTable(t: Table, x0: number, y0: number): { specs: ShapeSpec[]; refs: string[] } {
  const all = [...(t.columns ? [t.columns] : []), ...t.rows]
  const ncol = Math.max(...all.map((r) => r.length))
  if (!t.rows.length || !ncol) throw new Error('a table needs at least one row')
  const widths = Array.from({ length: ncol }, (_, c) => Math.max(90, Math.min(360, Math.max(...all.map((r) => (r[c] ?? '').length)) * MONO_W + 52)))
  const W = widths.reduce((a, b) => a + b, 0)
  const H = all.length * CELL_H
  const specs: ShapeSpec[] = [{ ref: 'table', type: 'frame', x: x0, y: y0, w: W, h: H, text: t.title }]
  const refs = ['table']
  all.forEach((row, r) => {
    const header = !!t.columns && r === 0
    let x = x0
    for (let c = 0; c < ncol; c++) {
      specs.push({
        type: 'geo', geo: 'rectangle', x, y: y0 + r * CELL_H, w: widths[c], h: CELL_H, text: row[c] ?? '',
        size: 's', font: header ? 'sans' : 'mono', align: 'start', dash: 'solid',
        color: header ? (t.color ?? 'grey') : 'grey', fill: header ? 'solid' : 'none', label_color: 'black',
      })
      refs.push(header ? `header/${c + 1}` : `row ${r + (t.columns ? 0 : 1)}/${c + 1}`)
      x += widths[c]
    }
  })
  return { specs, refs }
}
