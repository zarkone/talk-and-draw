// Read freehand strokes: what form a stroke has, and what it touches.
// The text this produces lets Claude tell "a circle around s12 and s13" from
// "a line from s4 to s9" without looking at a picture.

import { dist, pathLength, simplify, type P } from '../shared/geom.ts'
import type { BoardRecord } from '../shared/protocol.ts'
import type { IdMap } from './ids.ts'

export interface StrokeInfo {
  /** e.g. "circle", "straight line", "tick", "arrow". */
  kind: string
  /** e.g. "around s12, s13", "from s4 to s9". */
  relations: string[]
  /** Set on a stroke that is only a part of another one, e.g. an arrowhead. */
  partOf?: string
}

interface Stroke {
  rec: BoardRecord
  pts: P[]
  len: number
  closed: boolean
  kind: string
  /** For arrows: the tip, and the point where the shaft starts. */
  tip?: P
  tail?: P
  /** For brackets and curves: the side the open part faces. */
  opens?: 'left' | 'right' | 'up' | 'down'
}

interface Target {
  rec: BoardRecord
  b: { x: number; y: number; w: number; h: number }
}

const isStroke = (r: BoardRecord) => r.typeName === 'shape' && (r.type === 'draw' || r.type === 'highlight') && !!r._pts?.length

// ---------------------------------------------------------------- form

const turnAngle = (a: P, b: P, c: P) => {
  const a1 = Math.atan2(b[1] - a[1], b[0] - a[0])
  const a2 = Math.atan2(c[1] - b[1], c[0] - b[0])
  let d = ((a2 - a1) * 180) / Math.PI
  while (d > 180) d -= 360
  while (d < -180) d += 360
  return d // signed; with y down, positive = a right turn on screen
}

/** Merge neighbours closer than d: tldraw rounds corners into two close points. */
function merge(pts: P[], d: number): P[] {
  const out: P[] = [pts[0]]
  for (let i = 1; i < pts.length; i++) {
    const last = out[out.length - 1]
    if (dist(last, pts[i]) < d && i < pts.length - 1 && out.length > 1) out[out.length - 1] = [(last[0] + pts[i][0]) / 2, (last[1] + pts[i][1]) / 2]
    else if (dist(last, pts[i]) >= d || i === pts.length - 1) out.push(pts[i])
  }
  return out
}

const turnsOf = (pts: P[]) => pts.slice(1, -1).map((p, i) => turnAngle(pts[i], p, pts[i + 2]))

/** The point of a path farthest from the line between its ends, and how far it is. */
function farthest(pts: P[]): { p: P; d: number } {
  const a = pts[0], z = pts[pts.length - 1]
  const chord = dist(a, z) || 1
  let p = a, d = -1
  for (const q of pts) {
    const x = Math.abs((z[0] - a[0]) * (a[1] - q[1]) - (a[0] - q[0]) * (z[1] - a[1])) / chord
    if (x > d) (d = x), (p = q)
  }
  return { p, d }
}

function bbox(pts: P[]) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
  const x = Math.min(...xs), y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

function orientation(a: P, b: P): string {
  const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
  const abs = Math.abs(ang)
  if (abs < 20 || abs > 160) return 'horizontal'
  if (abs > 70 && abs < 110) return 'vertical'
  return 'diagonal'
}

function side(dx: number, dy: number): 'left' | 'right' | 'up' | 'down' {
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up'
}

function classify(rec: BoardRecord): Stroke {
  const pts = rec._pts!
  const len = pathLength(pts)
  const b = bbox(pts)
  const diag = Math.hypot(b.w, b.h)
  const s: Stroke = { rec, pts, len, closed: false, kind: 'stroke' }
  if (pts.length < 2 || len < 12) return { ...s, kind: 'dot' }

  const a = pts[0], z = pts[pts.length - 1]
  const chord = dist(a, z)
  // A coarse outline: only the corners that matter for the form.
  const coarse = merge(simplify(pts, Math.max(4, diag * 0.06)), Math.max(10, diag * 0.06))
  const turns = turnsOf(coarse)
  const reversals = turns.filter((t) => Math.abs(t) > 95).length

  s.closed = !!rec.props.isClosed || (len > 60 && chord < Math.max(18, len * 0.15))
  if (s.closed) {
    const c: P = [b.x + b.w / 2, b.y + b.h / 2]
    const r = pts.map((p) => dist(p, c))
    const mean = r.reduce((x, y) => x + y, 0) / r.length
    const cv = Math.sqrt(r.reduce((x, y) => x + (y - mean) ** 2, 0) / r.length) / mean
    const right = turns.filter((t) => Math.abs(t) > 55 && Math.abs(t) < 125).length
    if (right >= 3 && right <= 5 && cv > 0.12) s.kind = 'box'
    else if (cv < 0.2) s.kind = b.w > 1.6 * b.h || b.h > 1.6 * b.w ? 'oval' : 'circle'
    else s.kind = 'closed loop'
    return s
  }

  // A tip: the pen goes back on itself near the end (a one-stroke arrow).
  // Heads are small, so this needs a finer outline than the form does.
  const fine = simplify(pts, Math.max(3, diag * 0.025))
  const fineTurns = fine.slice(1, -1).map((p, i) => turnAngle(fine[i], p, fine[i + 2]))
  for (let i = fineTurns.length - 1; i >= 0; i--) {
    const v = fine[i + 1]
    const after = pathLength(fine.slice(i + 1))
    if (after > len * 0.35) break
    if (Math.abs(fineTurns[i]) > 120 && pathLength(fine.slice(0, i + 2)) > len * 0.55) {
      s.kind = 'arrow'
      s.tip = v
      s.tail = a
      return s
    }
  }

  if (chord / len > 0.92) {
    s.kind = `${orientation(a, z)} line`
    return s
  }
  if (reversals >= 3) {
    s.kind = 'zigzag (scribble)'
    return s
  }
  if (coarse.length === 3) {
    const [p, v, q] = coarse
    const l1 = dist(p, v), l2 = dist(v, q)
    if (l2 > 1.4 * l1 && q[1] < v[1] && v[1] > p[1] && Math.abs(turns[0]) > 40) {
      s.kind = 'tick (✓)'
      return s
    }
    if (Math.abs(turns[0]) > 50) {
      s.kind = 'V'
      s.tip = v
      // The V opens away from its vertex.
      s.opens = side((p[0] + q[0]) / 2 - v[0], (p[1] + q[1]) / 2 - v[1])
      return s
    }
  }
  const far = farthest(pts)
  // Offsets from the line between the ends, measured on the side of the bulge.
  const ux = (z[0] - a[0]) / (chord || 1), uy = (z[1] - a[1]) / (chord || 1)
  const off = (p: P) => (p[0] - a[0]) * -uy + (p[1] - a[1]) * ux
  const sign = Math.sign(off(far.p)) || 1
  // The curve opens away from the bulge.
  s.opens = side(uy * sign, -ux * sign)
  // A bracket ([, ⊔): most of its length runs at the full offset; an arc reaches it only in the middle.
  if (far.d >= 8 && far.d < chord * 0.6) {
    let atFull = 0
    for (let i = 1; i < pts.length; i++) {
      if (sign * off(pts[i]) >= 0.7 * far.d && sign * off(pts[i - 1]) >= 0.7 * far.d) atFull += dist(pts[i], pts[i - 1])
    }
    if (atFull > len * 0.6) {
      s.kind = 'bracket'
      return s
    }
  }
  const signChanges = turns.slice(1).filter((t, i) => Math.sign(t) !== Math.sign(turns[i]) && Math.abs(t) > 20).length
  if (signChanges >= 2 && far.d < len * 0.2) s.kind = 'wavy line'
  else s.kind = 'curve'
  return s
}

// ---------------------------------------------------------------- groups of strokes

/** Two strokes of an arrow: a shaft and a short V or line at one of its ends. */
function findArrowHeads(strokes: Stroke[], ids: IdMap, info: Map<string, StrokeInfo>) {
  for (const head of strokes) {
    if (head.closed || head.len > 160 || head.kind === 'arrow' || info.has(head.rec.id)) continue
    // The head's vertex: where a V turns, i.e. the point farthest from its ends' line.
    const hf = farthest(head.pts)
    const vertex = hf.d > dist(head.pts[0], head.pts[head.pts.length - 1]) * 0.2 ? hf.p : undefined
    let found = false
    for (const shaft of strokes) {
      if (found) break
      if (shaft === head || shaft.closed || shaft.len < head.len * 1.5 || shaft.kind === 'arrow' || info.has(shaft.rec.id) && info.get(shaft.rec.id)!.partOf) continue
      const ends: P[] = [shaft.pts[0], shaft.pts[shaft.pts.length - 1]]
      for (let e = 0; e < 2; e++) {
        const end = ends[e]
        // A V with its vertex on the end, or a short line that touches the end.
        const near = (vertex && dist(vertex, end) < 25) ||
          (head.len < 60 && head.len < shaft.len * 0.4 && Math.min(dist(head.pts[0], end), dist(head.pts[head.pts.length - 1], end)) < 20)
        if (!near) continue
        shaft.kind = 'arrow'
        shaft.tip = end
        shaft.tail = ends[1 - e]
        info.set(head.rec.id, { kind: 'arrowhead', relations: [], partOf: ids.short(shaft.rec.id) })
        found = true
        break
      }
    }
  }
}

function segmentsCross(a: P, b: P, c: P, d: P): P | undefined {
  const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])
  if (!den) return undefined
  const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den
  const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den
  if (t < 0.2 || t > 0.8 || u < 0.2 || u > 0.8) return undefined
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
}

/** Two straight strokes that cross near their middles: an X. */
function findCrosses(strokes: Stroke[], ids: IdMap, info: Map<string, StrokeInfo>) {
  const lines = strokes.filter((s) => s.kind.endsWith(' line'))
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const p = lines[i], q = lines[j]
      if (info.has(p.rec.id) || info.has(q.rec.id) || Math.max(p.len, q.len) > 2.2 * Math.min(p.len, q.len)) continue
      if (!segmentsCross(p.pts[0], p.pts[p.pts.length - 1], q.pts[0], q.pts[q.pts.length - 1])) continue
      p.kind = 'cross (X)'
      info.set(q.rec.id, { kind: 'second line of the cross', relations: [], partOf: ids.short(p.rec.id) })
    }
  }
}

// ---------------------------------------------------------------- relations to shapes

const inside = (p: P, b: Target['b'], pad = 0) => p[0] >= b.x - pad && p[0] <= b.x + b.w + pad && p[1] >= b.y - pad && p[1] <= b.y + b.h + pad
const center = (b: Target['b']): P => [b.x + b.w / 2, b.y + b.h / 2]

function inPolygon(p: P, poly: P[]): boolean {
  let hit = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

/** The smallest shape at a point (with some slack), not counting frames. */
function shapeAt(p: P, targets: Target[], pad = 20): Target | undefined {
  let best: Target | undefined
  for (const t of targets) {
    if (t.rec.type === 'frame' || !inside(p, t.b, pad)) continue
    if (!best || t.b.w * t.b.h < best.b.w * best.b.h) best = t
  }
  return best
}

/** The first shape along a ray, up to `reach` away. */
function shapeAlong(from: P, dir: P, targets: Target[], self: Set<Target>, reach = 250): Target | undefined {
  const n = Math.hypot(dir[0], dir[1]) || 1
  for (let d = 0; d <= reach; d += 10) {
    const p: P = [from[0] + (dir[0] / n) * d, from[1] + (dir[1] / n) * d]
    const t = shapeAt(p, targets, 6)
    if (t && !self.has(t)) return t
  }
  return undefined
}

function relations(s: Stroke, targets: Target[], ids: IdMap): string[] {
  const id = (t: Target) => ids.short(t.rec.id)
  const list = (ts: Target[]) => ts.map(id).join(', ')
  const out: string[] = []
  const b = bbox(s.pts)
  const a = s.pts[0], z = s.pts[s.pts.length - 1]

  if (s.closed) {
    const within = targets.filter((t) => inPolygon(center(t.b), s.pts) && !(inside([b.x, b.y], t.b) && inside([b.x + b.w, b.y + b.h], t.b)))
    // A frame counts only when nothing smaller is circled.
    const plain = within.filter((t) => t.rec.type !== 'frame')
    if (plain.length) out.push(`around ${list(plain)}`)
    else if (within.length) out.push(`around ${list(within)}`)
  }

  if (s.kind === 'arrow') {
    const tail = shapeAt(s.tail!, targets)
    const at = shapeAt(s.tip!, targets, 30)
    const fromTail = tail && tail !== at ? `from ${id(tail)} ` : ''
    if (at && at !== tail) out.push(`${fromTail}pointing at ${id(at)}`)
    else {
      // Find the shaft direction near the tip, and look further along it.
      const i = s.pts.findIndex((p) => p === s.tip)
      const prev = s.pts[Math.max(0, (i >= 0 ? i : s.pts.length - 1) - 2)] ?? s.tail!
      const next = shapeAlong(s.tip!, [s.tip![0] - prev[0], s.tip![1] - prev[1]], targets, new Set(tail ? [tail] : []))
      if (next) out.push(`${fromTail}pointing toward ${id(next)}`)
      else if (fromTail) out.push(fromTail.trim())
    }
    return out
  }

  if (!s.closed) {
    if (s.kind === 'horizontal line') {
      const under = targets.filter((t) => t.rec.type !== 'frame' && Math.min(a[1], z[1]) >= t.b.y + t.b.h * 0.85 && a[1] <= t.b.y + t.b.h + 35 && Math.min(b.x + b.w, t.b.x + t.b.w) - Math.max(b.x, t.b.x) >= t.b.w * 0.4)
      if (under.length) {
        out.push(`under ${list(under)} (underlines it)`)
        return out
      }
    }
    // Marks over a shape: a cross, a scribble or a line through it.
    const over = targets.filter((t) => t.rec.type !== 'frame' && s.pts.filter((p) => inside(p, t.b, 8)).length >= s.pts.length * 0.7 && b.w >= t.b.w * 0.4)
    if (over.length && /cross|zigzag|line/.test(s.kind)) {
      const what = s.rec.type === 'highlight' ? ' (highlights it)' : s.kind === 'horizontal line' ? ' (strikes it through)' : ''
      out.push(`over ${list(over)}${what}`)
      return out
    }
    if (s.kind === 'bracket' || s.kind === 'V') {
      // What sits on the open side of a bracket.
      const vertical = b.h > b.w
      const facing = targets.filter((t) => {
        if (t.rec.type === 'frame') return false
        const [cx, cy] = center(t.b)
        if (vertical) {
          if (cy < b.y - 10 || cy > b.y + b.h + 10) return false
          return s.opens === 'right' ? cx > b.x && cx < b.x + b.w + 400 : cx < b.x + b.w && cx > b.x - 400
        }
        if (cx < b.x - 10 || cx > b.x + b.w + 10) return false
        return s.opens === 'down' ? cy > b.y && cy < b.y + b.h + 400 : cy < b.y + b.h && cy > b.y - 400
      })
      if (s.kind === 'bracket' && facing.length) out.push(`groups ${list(facing)} (opens ${s.opens})`)
      else if (s.kind === 'bracket') out.push(`opens ${s.opens}`)
      else {
        const at = shapeAlong(s.tip!, [s.tip![0] - (a[0] + z[0]) / 2, s.tip![1] - (a[1] + z[1]) / 2], targets, new Set())
        if (at) out.push(`its point aims at ${id(at)}`)
      }
      if (out.length) return out
    }
    // Connections: where the pen went down and where it came up.
    const from = shapeAt(a, targets), to = shapeAt(z, targets)
    if (from && to && from === to) {
      if (s.pts.every((p) => inside(p, from.b, 10))) out.push(`on ${id(from)}`)
      else out.push(`starts and ends at ${id(from)}`)
    } else if (from || to) {
      out.push([from && `from ${id(from)}`, to && `to ${id(to)}`].filter(Boolean).join(' '))
    }
    if (s.kind === 'curve' && s.opens) out.push(`bulges ${({ left: 'right', right: 'left', up: 'down', down: 'up' } as const)[s.opens]}`)
  } else if (!out.length) {
    const host = targets.filter((t) => t.rec.type !== 'frame' && inside([b.x, b.y], t.b, 4) && inside([b.x + b.w, b.y + b.h], t.b, 4))
    if (host.length) out.push(`inside ${id(host[0])}`)
  }

  if (!out.length) {
    // Nothing touched: name the closest shape, if one is close.
    let best: { t: Target; d: number } | undefined
    const c = center(b)
    for (const t of targets) {
      if (t.rec.type === 'frame') continue
      const dx = Math.max(t.b.x - (b.x + b.w), b.x - (t.b.x + t.b.w), 0)
      const dy = Math.max(t.b.y - (b.y + b.h), b.y - (t.b.y + t.b.h), 0)
      const d = Math.hypot(dx, dy)
      if (d < 80 && (!best || d < best.d)) best = { t, d }
    }
    if (best) {
      const [tx, ty] = center(best.t.b)
      out.push(`${({ left: 'left of', right: 'right of', up: 'above', down: 'below' } as const)[side(c[0] - tx, c[1] - ty)]} ${id(best.t)}`)
    }
  }
  return out
}

// ---------------------------------------------------------------- entry point

const memo = new WeakMap<Map<string, BoardRecord>, Map<string, StrokeInfo>>()

/** Form and relations of every freehand stroke on the board, by tldraw id. */
export function analyzeStrokes(board: Map<string, BoardRecord>, ids: IdMap): Map<string, StrokeInfo> {
  const hit = memo.get(board)
  if (hit) return hit
  const recs = [...board.values()]
  // Oldest first, so the same board always reads the same way.
  const num = (r: BoardRecord) => Number(ids.short(r.id).slice(1))
  const strokes = recs.filter(isStroke).sort((x, y) => num(x) - num(y)).map(classify)
  const targets: Target[] = recs
    .filter((r) => r.typeName === 'shape' && r._b && !isStroke(r) && r.type !== 'arrow' && r.type !== 'line')
    .map((r) => ({ rec: r, b: r._b! }))

  const info = new Map<string, StrokeInfo>()
  findArrowHeads(strokes, ids, info)
  findCrosses(strokes, ids, info)
  for (const s of strokes) {
    if (info.has(s.rec.id)) continue
    info.set(s.rec.id, { kind: s.kind, relations: relations(s, targets, ids) })
  }
  memo.set(board, info)
  return info
}

/** A stroke's path as text: up to 16 points, starting where the pen went down. */
export function pathText(rec: BoardRecord): string {
  let pts = rec._pts ?? []
  if (pts.length > 16) {
    const step = (pts.length - 1) / 15
    pts = Array.from({ length: 16 }, (_, i) => pts[Math.round(i * step)])
  }
  return pts.map(([x, y]) => `(${x},${y})`).join(' ')
}

/**
 * Read one path that is not a shape on the board (a laser trail): its form, and what it touches.
 * No short id is given to the path itself.
 */
export function readPath(pts: P[], board: Map<string, BoardRecord>, ids: IdMap): StrokeInfo {
  const b = bbox(pts)
  const rec: BoardRecord = { id: 'laser', typeName: 'shape', type: 'draw', props: {}, _pts: pts, _b: b }
  const s = classify(rec)
  const targets: Target[] = [...board.values()]
    .filter((r) => r.typeName === 'shape' && r._b && !isStroke(r) && r.type !== 'arrow' && r.type !== 'line')
    .map((r) => ({ rec: r, b: r._b! }))
  return { kind: s.kind, relations: relations(s, targets, ids) }
}
