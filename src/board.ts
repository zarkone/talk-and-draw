import { b64Vecs, Box as TLBox, getArrowInfo, getIndices, renderPlaintextFromRichText, toRichText, type Editor, type TLBinding, type TLPageId, type TLRecord, type TLShape, type TLShapeId } from 'tldraw'
import { simplifyTo, type P } from '../shared/geom.ts'
import type { ApplyOp, BoardRecord, Box, ImageParams, PageInfo, ShapePatch, ShapeSpec, Side } from '../shared/protocol.ts'

/** Last known serialized form of each record, so deletes still have bounds and text. */
const cache = new Map<string, BoardRecord>()

export function serialize(editor: Editor, rec: TLRecord): BoardRecord | undefined {
  if (rec.typeName === 'binding') {
    const b = rec as TLBinding
    const out: BoardRecord = { id: b.id, typeName: 'binding', type: b.type, fromId: b.fromId, toId: b.toId, props: b.props as any }
    cache.set(b.id, out)
    return out
  }
  if (rec.typeName !== 'shape') return undefined
  const s = rec as TLShape
  const props = s.props as Record<string, any>
  const out: BoardRecord = {
    id: s.id,
    typeName: 'shape',
    type: s.type,
    x: s.x,
    y: s.y,
    rotation: s.rotation,
    parentId: s.parentId,
    // Freehand point data is useless as text and large: leave it out.
    props: s.type === 'draw' || s.type === 'highlight' ? { color: props.color, size: props.size, fill: props.fill } : props,
  }
  if (editor.getShape(s.id)) {
    const b = editor.getShapePageBounds(s.id)
    if (b) out._b = { x: b.x, y: b.y, w: b.w, h: b.h }
    if (s.type === 'draw' || s.type === 'highlight') out._pts = strokePoints(editor, s)
  } else {
    out._b = cache.get(s.id)?._b
    out._pts = cache.get(s.id)?._pts
  }
  if (props.richText) {
    try {
      out._text = renderPlaintextFromRichText(editor, props.richText).trim() || undefined
    } catch {
      /* ignore */
    }
  } else if (typeof props.name === 'string' && props.name) {
    out._text = props.name
  }
  cache.set(s.id, out)
  return out
}

export const cached = (id: string) => cache.get(id)

/** The path of a freehand stroke in page coordinates, simplified to at most 48 points. */
function strokePoints(editor: Editor, s: TLShape): [number, number][] | undefined {
  try {
    const m = editor.getShapePageTransform(s)
    // A highlighter's geometry is the outline of its wide stroke: read its center line from the points it stores.
    const local = s.type === 'highlight'
      ? (s.props as any).segments.flatMap((seg: { path: string; dim?: 2 | 3 }) => b64Vecs.decodePoints(seg.path, seg.dim ?? 3)).map((v: { x: number; y: number }) => ({ x: v.x * ((s.props as any).scale ?? 1), y: v.y * ((s.props as any).scale ?? 1) }))
      : editor.getShapeGeometry(s).vertices
    const pts: P[] = local.map((v: { x: number; y: number }) => {
      const p = m.applyToPoint(v)
      return [p.x, p.y]
    })
    if (!pts.length) return undefined
    return simplifyTo(pts, 2, 48).map(([x, y]) => [Math.round(x), Math.round(y)])
  } catch {
    return undefined
  }
}

export function pageInfo(editor: Editor): PageInfo {
  const cur = editor.getCurrentPage()
  return { current: { id: cur.id, name: cur.name }, all: editor.getPages().map((p) => ({ id: p.id, name: p.name })) }
}

/** All shapes and bindings on the current page. */
export function serializeBoard(editor: Editor): BoardRecord[] {
  const shapes = editor.getCurrentPageShapes()
  const onPage = new Set<string>(shapes.map((s) => s.id))
  const out: BoardRecord[] = []
  for (const s of shapes) out.push(serialize(editor, s)!)
  for (const r of editor.store.allRecords()) {
    if (r.typeName === 'binding' && onPage.has((r as TLBinding).fromId)) out.push(serialize(editor, r)!)
  }
  return out
}

export const isFreehand = (r?: BoardRecord) => r?.type === 'draw' || r?.type === 'highlight'

// ---------------------------------------------------------------- Claude's edits

const strip = <T extends Record<string, any>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

const ANCHORS: Record<Side, { x: number; y: number }> = {
  center: { x: 0.5, y: 0.5 },
  top: { x: 0.5, y: 0 },
  bottom: { x: 0.5, y: 1 },
  left: { x: 0, y: 0.5 },
  right: { x: 1, y: 0.5 },
}

function endPoint(editor: Editor, e: ShapeSpec['from'], side: Side = 'center'): { x: number; y: number } {
  if (!e) return { x: 0, y: 0 }
  if (typeof e !== 'string') return e
  const b = editor.getShapePageBounds(e as TLShapeId)
  if (!b) throw new Error(`target shape ${e} does not exist`)
  const a = ANCHORS[side]
  return { x: b.x + a.x * b.w, y: b.y + a.y * b.h }
}

/** Arrow style fields of a spec or patch, as tldraw props. */
function arrowProps(s: ShapePatch) {
  return strip({
    bend: s.bend,
    arrowheadStart: s.start_head,
    arrowheadEnd: s.end_head,
    kind: s.kind,
    labelPosition: s.label_pos,
  })
}

function create(editor: Editor, id: TLShapeId, s: ShapeSpec) {
  const style = strip({ color: s.color, size: s.size, font: s.font })
  const rich = s.text !== undefined ? toRichText(s.text) : undefined
  switch (s.type) {
    case 'geo':
      editor.createShape({
        id, type: 'geo', x: s.x ?? 0, y: s.y ?? 0,
        props: strip({ geo: s.geo ?? 'rectangle', w: s.w ?? 160, h: s.h ?? 80, richText: rich, fill: s.fill, dash: s.dash, align: s.align, verticalAlign: s.valign, labelColor: s.label_color, ...style }),
      } as any)
      break
    case 'text':
      editor.createShape({ id, type: 'text', x: s.x ?? 0, y: s.y ?? 0, props: strip({ richText: rich, ...style }) } as any)
      break
    case 'note':
      editor.createShape({ id, type: 'note', x: s.x ?? 0, y: s.y ?? 0, props: strip({ richText: rich, ...style }) } as any)
      break
    case 'badge': {
      // A small numbered disc on an arrow (at t along it) or on a shape's top-left corner.
      const target = editor.getShape(s.on as TLShapeId)
      if (!target) throw new Error(`badge target ${s.on} does not exist`)
      let at = { x: 0, y: 0 }
      const info = target.type === 'arrow' ? getArrowInfo(editor, target as any) : undefined
      if (info) {
        const m = editor.getShapePageTransform(target)
        const S = m.applyToPoint(info.start.point), E = m.applyToPoint(info.end.point)
        const M = 'middle' in info ? m.applyToPoint(info.middle) : { x: (S.x + E.x) / 2, y: (S.y + E.y) / 2 }
        // A quadratic curve through start, middle and end: close enough to the arrow's arc.
        const t = s.t ?? 0.5
        const C = { x: 2 * M.x - (S.x + E.x) / 2, y: 2 * M.y - (S.y + E.y) / 2 }
        at = { x: (1 - t) ** 2 * S.x + 2 * t * (1 - t) * C.x + t * t * E.x, y: (1 - t) ** 2 * S.y + 2 * t * (1 - t) * C.y + t * t * E.y }
      } else {
        const b = editor.getShapePageBounds(target)!
        at = { x: b.x, y: b.y }
      }
      // At scale 0.6 a label's padding shrinks too, so a small disc does not grow to fit its number.
      const r = 20
      editor.createShape({
        id, type: 'geo', x: at.x - r, y: at.y - r,
        props: strip({ geo: 'ellipse', w: 2 * r, h: 2 * r, scale: 0.6, richText: rich, fill: 'fill', dash: 'solid', labelColor: 'white', color: s.color ?? 'violet', size: 'm', font: 'sans' }),
      } as any)
      break
    }
    case 'frame':
      editor.createShape({ id, type: 'frame', x: s.x ?? 0, y: s.y ?? 0, props: strip({ w: s.w ?? 400, h: s.h ?? 300, name: s.text }) } as any)
      break
    case 'arrow': {
      const a = endPoint(editor, s.from, s.from_side)
      const b = endPoint(editor, s.to, s.to_side)
      editor.createShape({
        id, type: 'arrow', x: a.x, y: a.y,
        props: strip({ start: { x: 0, y: 0 }, end: { x: b.x - a.x, y: b.y - a.y }, richText: rich, dash: s.dash, ...arrowProps(s), ...style }),
      } as any)
      const bind = (terminal: 'start' | 'end', target: ShapeSpec['from'], side: Side = 'center') => {
        if (typeof target !== 'string') return
        editor.createBindings([{
          type: 'arrow', fromId: id, toId: target as TLShapeId,
          props: { terminal, normalizedAnchor: ANCHORS[side], isExact: false, isPrecise: side !== 'center', snap: 'none' },
        } as any])
      }
      bind('start', s.from, s.from_side)
      bind('end', s.to, s.to_side)
      break
    }
    case 'stroke': {
      // A pen (or highlighter) stroke, stored the way tldraw stores freehand input.
      const pts = s.points ?? []
      if (pts.length < 2) throw new Error('a stroke needs at least 2 points')
      const o = pts[0]
      const path = b64Vecs.encodePoints2D(pts.map((p) => ({ x: p.x - o.x, y: p.y - o.y })))
      const segments = [{ type: 'free', path, dim: 2 }]
      editor.createShape({
        id, type: s.highlight ? 'highlight' : 'draw', x: o.x, y: o.y,
        props: s.highlight
          ? strip({ segments, isComplete: true, isPen: false, ...style })
          : strip({ segments, isComplete: true, isClosed: !!s.closed, isPen: false, ...style }),
      } as any)
      break
    }
    case 'line': {
      const pts = s.points ?? []
      if (pts.length < 2) throw new Error('a line needs at least 2 points')
      const o = pts[0]
      const keys = getIndices(pts.length)
      const points = Object.fromEntries(pts.map((p, i) => {
        const pid = `p${i}`
        return [pid, { id: pid, index: keys[i], x: p.x - o.x, y: p.y - o.y }]
      }))
      editor.createShape({
        id, type: 'line', x: o.x, y: o.y,
        props: strip({ points, spline: s.smooth === false ? 'line' : 'cubic', dash: s.dash, ...style }),
      } as any)
      break
    }
  }
}

function update(editor: Editor, id: TLShapeId, p: ShapePatch) {
  const shape = editor.getShape(id)
  if (!shape) throw new Error(`shape ${id} does not exist`)
  const props: Record<string, any> = shape.type === 'arrow' ? arrowProps(p) : {}
  const has = (k: string) => k in (shape.props as object)
  for (const k of ['geo', 'color', 'fill', 'dash', 'size', 'w', 'h'] as const) {
    if (p[k] !== undefined && has(k)) props[k] = p[k]
  }
  if (p.text !== undefined) {
    if (has('richText')) props.richText = toRichText(p.text)
    else if (has('name')) props.name = p.text
  }
  // Claude speaks page coordinates; a child of a frame stores coordinates relative to the frame.
  let pos = {}
  if (p.x !== undefined || p.y !== undefined) {
    const cur = editor.getShapePageBounds(id)!
    const local = editor.getPointInParentSpace(id, { x: p.x ?? cur.x, y: p.y ?? cur.y })
    pos = { x: local.x, y: local.y }
  }
  editor.updateShape({ id, type: shape.type, ...pos, props } as any)
}

/**
 * Put a shape into the smallest frame that fully contains it, or back onto the
 * page if it no longer sits in a frame. tldraw already parents a new shape
 * into the frame under it, but a programmatic move does not change the
 * parent, so a shape Claude moves into or out of a frame needs this.
 */
function fitIntoFrame(editor: Editor, id: TLShapeId) {
  const shape = editor.getShape(id)
  if (!shape || shape.type === 'arrow' || shape.type === 'frame') return
  const b = editor.getShapePageBounds(id)
  if (!b) return
  let best: { id: TLShapeId; area: number } | undefined
  for (const f of editor.getCurrentPageShapes()) {
    if (f.type !== 'frame' || f.id === id) continue
    const fb = editor.getShapePageBounds(f.id)
    if (!fb || b.minX < fb.minX || b.minY < fb.minY || b.maxX > fb.maxX || b.maxY > fb.maxY) continue
    const area = fb.w * fb.h
    if (!best || area < best.area) best = { id: f.id, area }
  }
  const target = best?.id ?? editor.getCurrentPageId()
  if (shape.parentId !== target && (best || editor.getShape(shape.parentId as TLShapeId)?.type === 'frame')) {
    editor.reparentShapes([id], target)
  }
}

/** Apply Claude's ops. They are merged as "remote" changes, so they do not show up as user gestures. */
export function applyOps(editor: Editor, ops: ApplyOp[]) {
  // Check everything first, so a bad call fails before the transaction and changes nothing.
  const created = new Set(ops.filter((o) => o.op === 'create').map((o) => o.id))
  const exists = (id: string) => created.has(id) || !!editor.getShape(id as TLShapeId)
  const missing = new Set<string>()
  for (const o of ops) {
    if (o.op !== 'create') {
      if (!exists(o.id)) missing.add(o.id)
    } else if (o.spec.type === 'arrow') {
      for (const end of [o.spec.from, o.spec.to]) if (typeof end === 'string' && !exists(end)) missing.add(end)
    } else if (o.spec.type === 'badge' && o.spec.on && !exists(o.spec.on)) missing.add(o.spec.on)
  }
  if (missing.size) throw new Error(`not on the board: ${[...missing].join(', ')}`)

  // Frames first, so shapes can go into them; arrows last, so they can bind to shapes from the same call.
  const rank = (o: ApplyOp) => (o.op !== 'create' ? 1 : o.spec.type === 'frame' ? 0 : o.spec.type === 'arrow' ? 2 : o.spec.type === 'badge' ? 3 : 1)
  const sorted = [...ops].sort((a, b) => rank(a) - rank(b))
  editor.store.mergeRemoteChanges(() => {
    editor.run(() => {
      for (const o of sorted) {
        if (o.op === 'create') create(editor, o.id as TLShapeId, o.spec)
        else if (o.op === 'update') update(editor, o.id as TLShapeId, o.patch)
        else editor.deleteShapes([o.id as TLShapeId])
        if (o.op !== 'delete') fitIntoFrame(editor, o.id as TLShapeId)
      }
    })
  })
}

/**
 * PNG (base64) of some shapes, or of a page area, at most ~1600px on its long side.
 * With `labels`, each labelled shape in the picture gets a small badge with its short id.
 */
export async function exportPng(editor: Editor, params: ImageParams = {}): Promise<string | null> {
  const area = params.bounds
  let shapeIds = (params.ids ?? [...editor.getCurrentPageShapeIds()]) as TLShapeId[]
  if (area) {
    shapeIds = shapeIds.filter((id) => {
      const b = editor.getShapePageBounds(id)
      return b && b.maxX > area.x && b.minX < area.x + area.w && b.maxY > area.y && b.minY < area.y + area.h
    })
  }
  if (!shapeIds.length) return null
  const bs = shapeIds.map((id) => editor.getShapePageBounds(id)!).filter(Boolean)
  const box: Box = area ?? (() => {
    const x = Math.min(...bs.map((b) => b.minX)), y = Math.min(...bs.map((b) => b.minY))
    return { x, y, w: Math.max(...bs.map((b) => b.maxX)) - x, h: Math.max(...bs.map((b) => b.maxY)) - y }
  })()
  const padding = area ? 0 : 32
  const scale = Math.min(2, 1600 / Math.max(box.w + 2 * padding, box.h + 2 * padding, 1))
  const { blob } = await editor.toImage(shapeIds, {
    format: 'png', background: true, padding, scale, pixelRatio: 1,
    bounds: area ? new TLBox(area.x, area.y, area.w, area.h) : undefined,
  })
  const out = params.labels ? await addBadges(editor, blob, shapeIds, params.labels, box, padding) : blob
  return blobToBase64(out)
}

/** Draw a small short-id badge on each labelled shape. */
async function addBadges(editor: Editor, png: Blob, shapeIds: TLShapeId[], labels: Record<string, string>, box: Box, padding: number): Promise<Blob> {
  const img = await createImageBitmap(png)
  const canvas = new OffscreenCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0)
  // toImage may round the size; map page coordinates with the real image size.
  const sx = img.width / (box.w + 2 * padding), sy = img.height / (box.h + 2 * padding)
  const toPx = (x: number, y: number) => [(x - box.x + padding) * sx, (y - box.y + padding) * sy]
  ctx.font = 'bold 12px sans-serif'
  ctx.textBaseline = 'middle'
  for (const id of shapeIds) {
    const label = labels[id]
    const shape = editor.getShape(id)
    const b = editor.getShapePageBounds(id)
    if (!label || !shape || !b) continue
    // Boxes: the top-left corner. Strokes: where the stroke starts. Arrows and lines: the middle.
    let at = { x: b.x, y: b.y }
    if (shape.type === 'draw' || shape.type === 'highlight') {
      const p0 = cached(id)?._pts?.[0]
      if (p0) at = { x: p0[0], y: p0[1] }
    } else if (shape.type === 'arrow' || shape.type === 'line') at = { x: b.center.x, y: b.center.y }
    const [px, py] = toPx(at.x, at.y)
    const w = ctx.measureText(label).width + 6
    const x = Math.max(0, Math.min(img.width - w, px - 2)), y = Math.max(8, Math.min(img.height - 8, py))
    ctx.fillStyle = 'rgba(124, 58, 237, 0.85)'
    ctx.fillRect(x, y - 8, w, 16)
    ctx.fillStyle = 'white'
    ctx.fillText(label, x + 3, y)
  }
  return canvas.convertToBlob({ type: 'image/png' })
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}

// ---------------------------------------------------------------- pages and camera

export function pageOp(editor: Editor, p: { create?: string; go?: string }): PageInfo {
  if (p.create) {
    const name = p.create
    if (editor.getPages().some((x) => x.name === name)) throw new Error(`a page named "${name}" exists; use go_to_page`)
    editor.createPage({ name })
    const page = editor.getPages().find((x) => x.name === name)!
    editor.setCurrentPage(page.id)
  } else if (p.go) {
    const want = p.go.toLowerCase()
    const page = editor.getPages().find((x) => x.name.toLowerCase() === want || x.id === p.go)
    if (!page) throw new Error(`no page "${p.go}"; pages: ${editor.getPages().map((x) => x.name).join(', ')}`)
    editor.setCurrentPage(page.id as TLPageId)
  }
  return pageInfo(editor)
}

export function zoomTo(editor: Editor, ids?: string[]) {
  if (!ids?.length) {
    editor.zoomToFit({ animation: { duration: 400 } })
    return
  }
  const bs = ids.map((id) => editor.getShapePageBounds(id as TLShapeId)).filter(Boolean)
  if (!bs.length) throw new Error('none of those shapes is on the current page')
  const x = Math.min(...bs.map((b) => b!.minX)), y = Math.min(...bs.map((b) => b!.minY))
  const w = Math.max(...bs.map((b) => b!.maxX)) - x, h = Math.max(...bs.map((b) => b!.maxY)) - y
  editor.zoomToBounds({ x, y, w, h }, { inset: 80, targetZoom: 1.5, animation: { duration: 400 } })
}
