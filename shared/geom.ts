// Small geometry helpers shared by the browser and the server.

export type P = [number, number]

const segDist = (p: P, a: P, b: P) => {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

/** Ramer–Douglas–Peucker: drop points closer than eps to the simplified line. */
export function simplify(pts: P[], eps: number): P[] {
  if (pts.length < 3) return pts
  let max = 0, at = 0
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], pts[0], pts[pts.length - 1])
    if (d > max) (max = d), (at = i)
  }
  if (max <= eps) return [pts[0], pts[pts.length - 1]]
  return [...simplify(pts.slice(0, at + 1), eps).slice(0, -1), ...simplify(pts.slice(at), eps)]
}

/** Simplify until at most `max` points are left. */
export function simplifyTo(pts: P[], eps: number, max: number): P[] {
  let out = simplify(pts, eps)
  while (out.length > max) out = simplify(pts, (eps *= 1.5))
  return out
}

export const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1])
export const pathLength = (pts: P[]) => pts.slice(1).reduce((s, p, i) => s + dist(p, pts[i]), 0)
export { segDist }
