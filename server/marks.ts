// Marks Claude puts on existing shapes: a loop around them, an underline, a
// strike-through, a cross, a tick, a bracket, a highlighter pass, a callout.
// They are pen strokes (tldraw draw/highlight shapes) computed from the
// targets' bounds, so they look drawn by hand and never change the targets.

import type { Box, ShapeSpec } from '../shared/protocol.ts'

export const MARK_TYPES = ['encircle', 'underline', 'strike', 'cross', 'tick', 'bracket', 'highlight', 'callout', 'steps'] as const
export type MarkType = (typeof MARK_TYPES)[number]

export interface Mark {
  type: MarkType
  /** Long (tldraw) ids of the shapes to mark. */
  targets: string[]
  label?: string
  color?: string
  side?: 'left' | 'right' | 'top' | 'bottom'
}

type Pt = { x: number; y: number }

/** A small, repeatable wobble, so marks look drawn by hand but do not change between calls. */
function rng(seed: string) {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h ^= h >>> 16) >>> 0) / 4294967296
  }
}

/** Points every ~5px along straight segments through `pts`, with a slight sideways wobble. */
function sample(pts: Pt[], wobble: number, rand: () => number): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1]
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    const n = Math.max(1, Math.round(len / 5))
    const nx = -(b.y - a.y) / (len || 1), ny = (b.x - a.x) / (len || 1)
    // One slow bend per segment: a hand does not draw ruler-straight lines.
    const bow = (rand() - 0.5) * 2 * wobble
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const t = k / n
      const off = Math.sin(Math.PI * t) * bow
      out.push({ x: a.x + (b.x - a.x) * t + nx * off, y: a.y + (b.y - a.y) * t + ny * off })
    }
  }
  return out
}

const round = (pts: Pt[]) => pts.map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }))

function union(bs: Box[]): Box {
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y))
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y }
}

const textW = (s: string) => Math.min(360, s.length * 10 + 16)
const TEXT_H = 28

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * The shapes (pen strokes, labels, arrows) that draw one mark.
 * `occupied` is what is on the page already; labels go where they do not cover it,
 * and are added to it, so the next mark's labels avoid them too.
 */
export function markSpecs(m: Mark, boxes: Box[], seed: string, occupied: Box[] = []): ShapeSpec[] {
  const rand = rng(seed)
  const b = union(boxes)
  const color = m.color ?? (m.type === 'highlight' ? 'yellow' : m.type === 'tick' ? 'green' : m.type === 'cross' || m.type === 'strike' ? 'red' : 'violet')
  const pen = (points: Pt[], extra: Partial<ShapeSpec> = {}): ShapeSpec => ({ type: 'stroke', points: round(points), color, size: 'm', ...extra })
  /** The first free spot among the candidates (top-left corners of the text), else the first. */
  const spot = (cands: Pt[], w: number): Pt => {
    const free = cands.find((c) => !occupied.some((o) => overlaps({ x: c.x - 6, y: c.y - 6, w: w + 12, h: TEXT_H + 12 }, o))) ?? cands[0]
    occupied.push({ x: free.x, y: free.y, w, h: TEXT_H })
    return free
  }
  const labelAt = (cands: Pt[], extra: Partial<ShapeSpec> = {}): ShapeSpec[] => {
    if (!m.label) return []
    const at = spot(cands, textW(m.label))
    return [{ type: 'text', x: at.x, y: at.y, text: m.label, color, size: 's', ...extra }]
  }
  const label = (x: number, y: number, extra: Partial<ShapeSpec> = {}) => labelAt([{ x, y }, { x, y: y - 40 }, { x, y: y + 40 }], extra)
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2

  switch (m.type) {
    case 'steps':
      throw new Error('steps are drawn by the mark tool itself')
    case 'encircle': {
      // A superellipse (|x/a|^n + |y/b|^n = 1) hugs a box more closely than an ellipse.
      // Through the box corners its half axes are w/2·2^(1/n) and h/2·2^(1/n); add room for the pen.
      const n = 3.5, k = Math.pow(2, 1 / n)
      const rx = (b.w / 2) * k + 16, ry = (b.h / 2) * k + 16
      const pts: Pt[] = []
      const start = -Math.PI * (0.55 + rand() * 0.1)
      const sweep = Math.PI * 2 * (1.06 + rand() * 0.04) // a little past the start, as a hand does
      const steps = Math.max(48, Math.round((Math.PI * (rx + ry)) / 6))
      const pw = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 2 / n)
      for (let i = 0; i <= steps; i++) {
        const t = i / steps, a = start + sweep * t
        const drift = 1 + 0.03 * Math.sin(a * 2 + rand() * 0.3) - 0.035 * t // the end comes in a bit
        pts.push({ x: cx + rx * drift * pw(Math.cos(a)), y: cy + ry * drift * pw(Math.sin(a)) })
      }
      const w = textW(m.label ?? '')
      return [pen(pts), ...labelAt([
        { x: cx + rx * 0.6, y: cy - ry - 18 }, { x: cx - rx * 0.6 - w, y: cy - ry - 18 },
        { x: cx + rx + 10, y: cy - TEXT_H / 2 }, { x: cx - rx - 10 - w, y: cy - TEXT_H / 2 },
        { x: cx + rx * 0.6, y: cy + ry + 8 }, { x: cx - rx * 0.6 - w, y: cy + ry + 8 },
      ])]
    }
    case 'underline': {
      const y = b.y + b.h + 7
      return [pen(sample([{ x: b.x - 4, y: y + 1 }, { x: b.x + b.w + 6, y: y - 2 }], 2.5, rand)), ...label(b.x + b.w + 14, y - 14)]
    }
    case 'strike': {
      return [pen(sample([{ x: b.x - 8, y: cy + 3 }, { x: b.x + b.w + 8, y: cy - 3 }], 2, rand)), ...label(b.x + b.w + 16, cy - 14)]
    }
    case 'cross': {
      const ix = b.w * 0.08, iy = b.h * 0.08
      return [
        pen(sample([{ x: b.x + ix, y: b.y + iy }, { x: b.x + b.w - ix, y: b.y + b.h - iy }], 3, rand)),
        pen(sample([{ x: b.x + b.w - ix, y: b.y + iy }, { x: b.x + ix, y: b.y + b.h - iy }], 3, rand)),
        ...label(b.x + b.w + 14, cy - 14),
      ]
    }
    case 'tick': {
      // A ✓ just outside the top-right corner.
      const s = Math.min(36, Math.max(22, b.h * 0.4)), x = b.x + b.w + 10, y = b.y - s * 0.3
      return [pen(sample([{ x, y: y + s * 0.55 }, { x: x + s * 0.35, y: y + s }, { x: x + s, y }], 1, rand)), ...label(x + s + 8, y + s * 0.2)]
    }
    case 'bracket': {
      // A square bracket with soft corners, on one side, its hooks toward the shapes.
      const side = m.side ?? 'right', gap = 22, hook = 16
      let pts: Pt[]
      let lab: ShapeSpec[]
      if (side === 'right' || side === 'left') {
        const x = side === 'right' ? b.x + b.w + gap : b.x - gap, d = side === 'right' ? -hook : hook
        pts = [{ x: x + d, y: b.y - 6 }, { x, y: b.y }, { x, y: b.y + b.h }, { x: x + d, y: b.y + b.h + 6 }]
        lab = side === 'right' ? label(x + 14, cy - 14) : label(x - 14 - textW(m.label ?? ''), cy - 14)
      } else {
        const y = side === 'bottom' ? b.y + b.h + gap : b.y - gap, d = side === 'bottom' ? -hook : hook
        pts = [{ x: b.x - 6, y: y + d }, { x: b.x, y }, { x: b.x + b.w, y }, { x: b.x + b.w + 6, y: y + d }]
        lab = side === 'bottom' ? label(cx - textW(m.label ?? '') / 2, y + 10) : label(cx - textW(m.label ?? '') / 2, y - 40)
      }
      return [pen(sample(pts, 2, rand)), ...lab]
    }
    case 'highlight': {
      // Highlighter passes across the shape, close enough to overlap.
      const passes = Math.max(1, Math.ceil(b.h / 42))
      const out: ShapeSpec[] = []
      for (let i = 0; i < passes; i++) {
        const y = b.y + (b.h * (i + 0.5)) / passes
        out.push(pen(sample([{ x: b.x - 4, y: y + 1 }, { x: b.x + b.w + 4, y: y - 1 }], 1.5, rand), { highlight: true, size: 'l' }))
      }
      return [...out, ...label(b.x + b.w + 14, cy - 14)]
    }
    case 'callout': {
      // A note-like text off to one side, with a curved arrow to the shape.
      if (!m.label) throw new Error('a callout needs a label')
      const side = m.side ?? 'right', w = textW(m.label)
      const by: Record<string, Pt[]> = {
        right: [{ x: b.x + b.w + 120, y: b.y - 60 }, { x: b.x + b.w + 120, y: b.y + b.h + 30 }, { x: b.x + b.w + 200, y: cy - 14 }],
        left: [{ x: b.x - 120 - w, y: b.y - 60 }, { x: b.x - 120 - w, y: b.y + b.h + 30 }, { x: b.x - 200 - w, y: cy - 14 }],
        top: [{ x: cx + 40, y: b.y - 130 }, { x: cx - 40 - w, y: b.y - 130 }, { x: cx + 40, y: b.y - 200 }],
        bottom: [{ x: cx + 40, y: b.y + b.h + 90 }, { x: cx - 40 - w, y: b.y + b.h + 90 }, { x: cx + 40, y: b.y + b.h + 160 }],
      }
      const order = [side, ...(['right', 'top', 'bottom', 'left'] as const).filter((x) => x !== side)]
      const at = spot(order.flatMap((o) => by[o]), w)
      return [
        { ref: `${seed}/callout`, type: 'text', x: at.x, y: at.y, text: m.label, color, size: 's' },
        { type: 'arrow', from: `${seed}/callout`, to: m.targets[0], color, size: 's', bend: side === 'left' ? -30 : 30 },
      ]
    }
  }
}
