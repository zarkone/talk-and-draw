// System-design component kinds, as extra values of tldraw's geo shape.
// A geo shape keeps everything tldraw gives it (label editing, styles, arrows
// that bind to its outline, export); only its outline changes.

import { DefaultToolbar, DefaultToolbarContent, GeoShapeUtil, PathBuilder, TldrawUiMenuItem, useIsToolSelected, useTools, type GeoTypeDefinition } from 'tldraw'
import { CUSTOM_GEOS, type CustomGeo } from '../shared/protocol.ts'

const p = () => new PathBuilder()

/** Height of the top ellipse of a cylinder. */
const capH = (w: number, h: number) => Math.min(h * 0.15, w * 0.12, 22)

const paths: Record<CustomGeo, GeoTypeDefinition['getPath']> = {
  // A cylinder.
  database: (w, h) => {
    const ry = capH(w, h), rx = w / 2
    return p()
      .moveTo(0, ry).arcTo(rx, ry, false, true, 0, w, ry).lineTo(w, h - ry).arcTo(rx, ry, false, true, 0, 0, h - ry).close()
      .moveTo(0, ry).arcTo(rx, ry, false, false, 0, w, ry)
  },
  // A box with message slots at its end.
  queue: (w, h) => {
    const g = Math.min(16, w * 0.08)
    const b = p().moveTo(0, 0).lineTo(w, 0).lineTo(w, h).lineTo(0, h).close()
    for (let k = 1; k <= 3; k++) b.moveTo(w - k * g, 0).lineTo(w - k * g, h)
    return b
  },
  // A box with a lightning bolt in its corner: fast, in memory.
  cache: (w, h) => {
    const s = Math.min(22, h * 0.3, w * 0.15), x = w - s - 6, y = 5
    return p().moveTo(0, 0).lineTo(w, 0).lineTo(w, h).lineTo(0, h).close()
      .moveTo(x + s * 0.6, y).lineTo(x + s * 0.15, y + s * 0.55).lineTo(x + s * 0.55, y + s * 0.55).lineTo(x + s * 0.3, y + s * 1.1)
  },
  // A bucket: a cylinder that narrows to the bottom.
  storage: (w, h) => {
    const ry = capH(w, h), rx = w / 2, inset = w * 0.1
    return p()
      .moveTo(0, ry).arcTo(rx, ry, false, true, 0, w, ry).lineTo(w - inset, h - ry * 0.8).arcTo(rx - inset, ry * 0.8, false, true, 0, inset, h - ry * 0.8).close()
      .moveTo(0, ry).arcTo(rx, ry, false, false, 0, w, ry)
  },
  // A browser window: a title bar with three dots.
  client: (w, h) => {
    const bar = Math.min(22, h * 0.25), r = Math.min(3, bar * 0.15)
    const b = p().moveTo(0, 0).lineTo(w, 0).lineTo(w, h).lineTo(0, h).close().moveTo(0, bar).lineTo(w, bar)
    for (let k = 0; k < 3; k++) {
      const cx = 12 + k * 11, cy = bar / 2
      b.moveTo(cx + r, cy).circularArcTo(r, false, true, cx - r, cy).circularArcTo(r, false, true, cx + r, cy)
    }
    return b
  },
  // A person that fills the shape: a head, and a body wide enough to carry the label (vertical align: end).
  user: (w, h) => {
    const r = Math.min(w * 0.2, h * 0.17), cx = w / 2, headY = r + 2
    const top = 2 * r + 10, bw = w / 2
    return p()
      .moveTo(cx + r, headY).circularArcTo(r, false, true, cx - r, headY).circularArcTo(r, false, true, cx + r, headY)
      .moveTo(0, h).lineTo(0, top + bw * 0.6).cubicBezierTo(w, top + bw * 0.6, 0, top - bw * 0.15, w, top - bw * 0.15).lineTo(w, h).close()
  },
  // The end of a state machine: a ring around a dot (the dot is a smaller ring).
  final: (w, h) => {
    const r = Math.min(w, h) / 2
    return ring(ring(p(), w / 2, h / 2, r), w / 2, h / 2, r * 0.55)
  },
  // Several instances of the same thing: a box with two boxes behind it.
  stack: (w, h) => {
    const o = Math.min(8, w * 0.05, h * 0.08)
    return p()
      .moveTo(0, 2 * o).lineTo(w - 2 * o, 2 * o).lineTo(w - 2 * o, h).lineTo(0, h).close()
      .moveTo(o, 2 * o).lineTo(o, o).lineTo(w - o, o).lineTo(w - o, h - o).lineTo(w - 2 * o, h - o)
      .moveTo(2 * o, o).lineTo(2 * o, 0).lineTo(w, 0).lineTo(w, h - 2 * o).lineTo(w - o, h - 2 * o)
  },
}

const ring = (b: PathBuilder, cx: number, cy: number, r: number) =>
  b.moveTo(cx + r, cy).circularArcTo(r, false, true, cx - r, cy).circularArcTo(r, false, true, cx + r, cy)

const sizes: Record<CustomGeo, { w: number; h: number }> = {
  database: { w: 160, h: 110 }, queue: { w: 200, h: 70 }, cache: { w: 160, h: 80 }, storage: { w: 150, h: 110 },
  client: { w: 180, h: 110 }, user: { w: 140, h: 150 }, stack: { w: 180, h: 90 }, final: { w: 36, h: 36 },
}

const labels: Record<CustomGeo, string> = {
  database: 'Database', queue: 'Queue / log', cache: 'Cache', storage: 'Object storage',
  client: 'Client app', user: 'User', stack: 'Instances', final: 'End state',
}

export const GeoWithKinds = GeoShapeUtil.configure({
  customGeoTypes: Object.fromEntries(CUSTOM_GEOS.map((g) => [g, { getPath: paths[g], snapType: 'polygon' as const, defaultSize: sizes[g], icon: `geo-${g}` }])),
})

// ---------------------------------------------------------------- icons and toolbar

/** The same outlines, drawn into a 30×30 icon. */
function icon(g: CustomGeo): string {
  // Icon proportions: closer to square than the shapes, so each icon fills its button.
  const { w, h } = ({ database: { w: 80, h: 100 }, storage: { w: 90, h: 100 }, user: { w: 90, h: 100 }, queue: { w: 100, h: 70 }, cache: { w: 100, h: 75 }, client: { w: 100, h: 80 }, stack: { w: 100, h: 80 }, final: { w: 100, h: 100 } } as const)[g]
  const k = 26 / Math.max(w, h)
  const d = paths[g](w, h, undefined as any, 1).toD()
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><g transform="translate(${(30 - w * k) / 2} ${(30 - h * k) / 2}) scale(${k})"><path d="${d}" fill="none" stroke="black" stroke-width="${1.8 / k}" stroke-linejoin="round" stroke-linecap="round"/></g></svg>`
  // tldraw puts this in an unquoted url(): base64 has no parentheses to break it.
  return `data:image/svg+xml;base64,${btoa(svg)}`
}

export const kindAssetUrls = { icons: Object.fromEntries(CUSTOM_GEOS.map((g) => [`geo-${g}`, icon(g)])) }
export const kindTranslations = { en: Object.fromEntries(CUSTOM_GEOS.map((g) => [`tool.${g}`, labels[g]])) }

function KindItem({ id }: { id: string }) {
  const tools = useTools()
  const selected = useIsToolSelected(tools[id])
  return tools[id] ? <TldrawUiMenuItem {...tools[id]} isSelected={selected} /> : null
}

/** The default toolbar, then the component kinds. */
export function ToolbarWithKinds() {
  return (
    <DefaultToolbar>
      <DefaultToolbarContent />
      {CUSTOM_GEOS.map((g) => <KindItem key={g} id={g} />)}
    </DefaultToolbar>
  )
}
