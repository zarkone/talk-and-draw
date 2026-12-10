// create_diagram: turn nodes, edges and groups into shapes, laid out with dagre.
// Claude says what the parts are and how they connect; this file decides where they go.

import dagre from '@dagrejs/dagre'
import type { ShapeSpec } from '../shared/protocol.ts'

export const NODE_KINDS = ['service', 'worker', 'database', 'cache', 'queue', 'storage', 'client', 'user', 'gateway', 'balancer', 'external', 'box', 'state', 'start', 'end', 'decision'] as const
export type NodeKind = (typeof NODE_KINDS)[number]

export const EDGE_STYLES = ['sync', 'async', 'two-way', 'plain'] as const
export type EdgeStyle = (typeof EDGE_STYLES)[number]

export interface DiagramNode {
  id: string
  label: string
  detail?: string
  kind?: NodeKind
  color?: string
  group?: string
}
export interface DiagramEdge {
  from: string
  to: string
  label?: string
  style?: EdgeStyle
  color?: string
}
export interface DiagramGroup {
  id: string
  label: string
  color?: string
}
export interface Diagram {
  direction?: 'right' | 'down'
  nodes: DiagramNode[]
  edges?: DiagramEdge[]
  groups?: DiagramGroup[]
}

export const GEO: Record<NodeKind, string> = {
  service: 'rectangle', worker: 'stack', database: 'database', cache: 'cache', queue: 'queue', storage: 'storage',
  client: 'client', user: 'user', gateway: 'hexagon', balancer: 'diamond', external: 'cloud', box: 'rectangle',
  state: 'oval', start: 'ellipse', end: 'final', decision: 'diamond',
}

/** A kind's default color, so a diagram reads at a glance. Claude can override it per node. */
export const COLOR: Partial<Record<NodeKind, string>> = {
  client: 'blue', user: 'blue', gateway: 'violet', balancer: 'violet', database: 'green', storage: 'green',
  cache: 'orange', queue: 'orange', external: 'grey',
}

// Label size at tldraw size "s" in the draw font, roughly.
const CHAR_W = 10.5
const LINE_H = 27

/** The box a node needs for its label, plus the room its outline takes. */
export function nodeSize(n: DiagramNode): { w: number; h: number } {
  // The start and end of a state machine are small dots.
  if (n.kind === 'start') return { w: 30, h: 30 }
  if (n.kind === 'end') return { w: 36, h: 36 }
  const lines = [n.label, ...(n.detail ? [n.detail] : [])]
  const longest = Math.max(...lines.map((l) => l.length))
  let w = Math.min(320, Math.max(150, longest * CHAR_W + 48))
  const wrapped = lines.reduce((s, l) => s + Math.max(1, Math.ceil((l.length * CHAR_W) / (w - 40))), 0)
  let h = Math.max(80, wrapped * LINE_H + 36)
  switch (n.kind ?? 'service') {
    case 'database':
    case 'storage':
      h += 40
      break
    case 'client':
      h += 26
      break
    case 'queue':
      w += 96 // the slots take the right end; the label is centered
      break
    case 'user':
      w = Math.max(w, 140)
      h = Math.max(h + 70, 150)
      break
    case 'worker':
      w += 16
      h += 16
      break
    case 'external':
      w *= 1.35
      h *= 1.45
      break
    case 'gateway':
      w += 50
      break
    case 'state':
      w += 24
      break
    case 'decision':
    case 'balancer':
      w *= 1.4
      h *= 1.5
      break
  }
  return { w: Math.round(w), h: Math.round(h) }
}

export interface Placed {
  /** Shapes to create, in order: groups first (so they sit behind), then nodes, then arrows. */
  specs: ShapeSpec[]
  /** The ref of each spec, same order. Node and group refs are their ids; arrows get e1, e2, … */
  refs: string[]
  bounds: { x: number; y: number; w: number; h: number }
}

/**
 * Lay out a diagram with its top-left corner at (x0, y0).
 * `existing` lists ids that edges may use but that are already on the board (short ids).
 */
export function layoutDiagram(d: Diagram, x0: number, y0: number, isExisting: (id: string) => boolean): Placed {
  const ids = new Set(d.nodes.map((n) => n.id))
  const groupIds = new Set((d.groups ?? []).map((g) => g.id))
  for (const n of d.nodes) if (n.group && !groupIds.has(n.group)) throw new Error(`node "${n.id}" is in group "${n.group}", which is not in groups`)
  if (ids.size !== d.nodes.length) throw new Error('node ids must be unique')
  for (const e of d.edges ?? []) {
    for (const end of [e.from, e.to]) if (!ids.has(end) && !isExisting(end)) throw new Error(`edge end "${end}" is not a node of this diagram nor a shape on the board`)
  }

  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true })
  // dagre does not know about the padding and title a group box gets (PAD, TITLE below): leave room for them.
  const extra = d.groups?.length ? 28 + 34 : 0
  g.setGraph({ rankdir: d.direction === 'down' ? 'TB' : 'LR', nodesep: 70 + extra, ranksep: 110 + (d.direction === 'down' ? extra : 28), edgesep: 30, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const grp of d.groups ?? []) g.setNode(grp.id, { label: grp.label })
  for (const n of d.nodes) {
    const { w, h } = nodeSize(n)
    g.setNode(n.id, { width: w, height: h })
    if (n.group) g.setParent(n.id, n.group)
  }
  const inner = (d.edges ?? []).map((e, i) => ({ e, i })).filter(({ e }) => ids.has(e.from) && ids.has(e.to))
  for (const { e, i } of inner) {
    const lw = e.label ? Math.min(220, e.label.length * 9 + 20) : 0
    g.setEdge(e.from, e.to, { width: lw, height: e.label ? 26 : 0, labelpos: 'c' }, `e${i}`)
  }
  dagre.layout(g)

  const specs: ShapeSpec[] = []
  const refs: string[] = []
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const grow = (x: number, y: number, w: number, h: number) => {
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h)
  }
  // dagre gives centers; the cluster box gets room for its title.
  const PAD = 28, TITLE = 34
  const groupBox = new Map<string, { x: number; y: number; w: number; h: number }>()
  for (const grp of d.groups ?? []) {
    const c = g.node(grp.id)
    if (!c || !c.width) continue
    const box = { x: c.x - c.width / 2 - PAD, y: c.y - c.height / 2 - PAD - TITLE, w: c.width + 2 * PAD, h: c.height + 2 * PAD + TITLE }
    groupBox.set(grp.id, box)
    grow(box.x, box.y, box.w, box.h)
  }
  const nodeBox = new Map<string, { x: number; y: number; w: number; h: number }>()
  for (const n of d.nodes) {
    const v = g.node(n.id)
    const box = { x: v.x - v.width / 2, y: v.y - v.height / 2, w: v.width, h: v.height }
    nodeBox.set(n.id, box)
    grow(box.x, box.y, box.w, box.h)
  }
  const dx = x0 - minX, dy = y0 - minY

  for (const grp of d.groups ?? []) {
    const b = groupBox.get(grp.id)
    if (!b) continue
    specs.push({
      ref: grp.id, type: 'geo', geo: 'rectangle', x: b.x + dx, y: b.y + dy, w: b.w, h: b.h, text: grp.label,
      dash: 'dashed', fill: 'none', color: grp.color ?? 'grey', size: 's', align: 'start', valign: 'start',
    })
    refs.push(grp.id)
  }
  for (const n of d.nodes) {
    const b = nodeBox.get(n.id)!
    const kind = n.kind ?? 'service'
    specs.push({
      ref: n.id, type: 'geo', geo: GEO[kind], x: b.x + dx, y: b.y + dy, w: b.w, h: b.h,
      text: kind === 'start' || kind === 'end' ? (n.label || undefined) : n.detail ? `${n.label}\n${n.detail}` : n.label,
      color: n.color ?? COLOR[kind], size: 's', valign: kind === 'user' ? 'end' : undefined,
      fill: kind === 'start' ? 'fill' : undefined,
    })
    refs.push(n.id)
  }

  // Arrows: follow dagre's route with a bend, and keep parallel edges apart.
  // Edges between the same two shapes, in either direction, fan out around the straight line.
  const pairKey = (e: DiagramEdge) => [e.from, e.to].sort().join('|')
  const pairTotal = new Map<string, number>()
  for (const e of d.edges ?? []) pairTotal.set(pairKey(e), (pairTotal.get(pairKey(e)) ?? 0) + 1)
  const pairSeen = new Map<string, number>()
  ;(d.edges ?? []).forEach((e, i) => {
    let bend = 0
    const key = pairKey(e)
    const n = pairTotal.get(key)!, j = pairSeen.get(key) ?? 0
    pairSeen.set(key, j + 1)
    if (e.from === e.to) {
      // drawn below as a loop
    } else if (n > 1) {
      // An offset in the frame of the sorted pair; an edge that runs the other way flips the sign.
      const o = 80 * (j - (n - 1) / 2)
      bend = [e.from, e.to].sort()[0] === e.from ? o : -o
    } else if (ids.has(e.from) && ids.has(e.to)) {
      const route = g.edge({ v: e.from, w: e.to, name: `e${i}` })?.points as { x: number; y: number }[] | undefined
      const a = nodeBox.get(e.from)!, b = nodeBox.get(e.to)!
      const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 }
      const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1
      if (route?.length) {
        const mid = route[Math.floor(route.length / 2)]
        // Positive bend bulges to the right of the direction of travel: the right normal is (-dy, dx).
        const off = ((mid.x - (ca.x + cb.x) / 2) * -(cb.y - ca.y) + (mid.y - (ca.y + cb.y) / 2) * (cb.x - ca.x)) / len
        if (Math.abs(off) > 20) bend = Math.max(-160, Math.min(160, off))
      }
    }
    const style = e.style ?? 'sync'
    // A self-transition: from the top of the shape round to its right side, bulging outward.
    const self = e.from === e.to
    if (self && e.label) {
      // A loop is too short to hold a label: put it beside the loop.
      const nb = nodeBox.get(e.from)
      if (nb) {
        // Left of the loop: the loop leaves the top and comes back on the right side.
        const tw = e.label.length * 10 + 16
        specs.push({ type: 'text', x: nb.x + dx + nb.w * 0.5 - 16 - tw, y: nb.y + dy - 50, text: e.label, color: e.color, size: 's' })
        refs.push(`e${i + 1}/label`)
      }
    }
    specs.push({
      type: 'arrow', from: e.from, to: e.to, text: self ? undefined : e.label, color: e.color, size: 's', bend: self ? -60 : bend || undefined,
      ...(self ? { from_side: 'top' as const, to_side: 'right' as const } : {}),
      dash: style === 'async' ? 'dashed' : undefined,
      start_head: style === 'two-way' ? 'arrow' : undefined,
      end_head: style === 'plain' ? 'none' : undefined,
    })
    refs.push(`e${i + 1}`)
  })

  return { specs, refs, bounds: { x: x0, y: y0, w: maxX - minX, h: maxY - minY } }
}
