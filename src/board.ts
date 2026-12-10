import { renderPlaintextFromRichText, toRichText, type Editor, type TLBinding, type TLRecord, type TLShape, type TLShapeId } from 'tldraw'
import type { ApplyOp, BoardRecord, ShapeSpec } from '../shared/protocol.ts'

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
  } else {
    out._b = cache.get(s.id)?._b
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

function endPoint(editor: Editor, e: ShapeSpec['from']): { x: number; y: number } {
  if (!e) return { x: 0, y: 0 }
  if (typeof e !== 'string') return e
  const b = editor.getShapePageBounds(e as TLShapeId)
  if (!b) throw new Error(`target shape ${e} does not exist`)
  return { x: b.center.x, y: b.center.y }
}

function create(editor: Editor, id: TLShapeId, s: ShapeSpec) {
  const style = strip({ color: s.color, size: s.size })
  const rich = s.text !== undefined ? toRichText(s.text) : undefined
  switch (s.type) {
    case 'geo':
      editor.createShape({
        id, type: 'geo', x: s.x ?? 0, y: s.y ?? 0,
        props: strip({ geo: s.geo ?? 'rectangle', w: s.w ?? 160, h: s.h ?? 80, richText: rich, fill: s.fill, dash: s.dash, ...style }),
      } as any)
      break
    case 'text':
      editor.createShape({ id, type: 'text', x: s.x ?? 0, y: s.y ?? 0, props: strip({ richText: rich, ...style }) } as any)
      break
    case 'note':
      editor.createShape({ id, type: 'note', x: s.x ?? 0, y: s.y ?? 0, props: strip({ richText: rich, ...style }) } as any)
      break
    case 'frame':
      editor.createShape({ id, type: 'frame', x: s.x ?? 0, y: s.y ?? 0, props: strip({ w: s.w ?? 400, h: s.h ?? 300, name: s.text }) } as any)
      break
    case 'arrow': {
      const a = endPoint(editor, s.from)
      const b = endPoint(editor, s.to)
      editor.createShape({
        id, type: 'arrow', x: a.x, y: a.y,
        props: strip({ start: { x: 0, y: 0 }, end: { x: b.x - a.x, y: b.y - a.y }, richText: rich, dash: s.dash, ...style }),
      } as any)
      const bind = (terminal: 'start' | 'end', target: ShapeSpec['from']) => {
        if (typeof target !== 'string') return
        editor.createBindings([{
          type: 'arrow', fromId: id, toId: target as TLShapeId,
          props: { terminal, normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false, snap: 'none' },
        } as any])
      }
      bind('start', s.from)
      bind('end', s.to)
      break
    }
  }
}

function update(editor: Editor, id: TLShapeId, p: Extract<ApplyOp, { op: 'update' }>['patch']) {
  const shape = editor.getShape(id)
  if (!shape) throw new Error(`shape ${id} does not exist`)
  const props: Record<string, any> = {}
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
    }
  }
  if (missing.size) throw new Error(`not on the board: ${[...missing].join(', ')}`)

  // Frames first, so shapes can go into them; arrows last, so they can bind to shapes from the same call.
  const rank = (o: ApplyOp) => (o.op !== 'create' ? 1 : o.spec.type === 'frame' ? 0 : o.spec.type === 'arrow' ? 2 : 1)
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

/** PNG of some shapes (default: the whole page) as base64, at most ~1600px wide. */
export async function exportPng(editor: Editor, ids?: string[]): Promise<string | null> {
  const shapeIds = (ids ?? [...editor.getCurrentPageShapeIds()]) as TLShapeId[]
  if (!shapeIds.length) return null
  const bounds = shapeIds.map((id) => editor.getShapePageBounds(id)).filter(Boolean)
  const w = Math.max(...bounds.map((b) => b!.maxX)) - Math.min(...bounds.map((b) => b!.minX))
  const h = Math.max(...bounds.map((b) => b!.maxY)) - Math.min(...bounds.map((b) => b!.minY))
  const scale = Math.min(1, 1600 / Math.max(w, h, 1))
  const { blob } = await editor.toImage(shapeIds, { format: 'png', background: true, padding: 32, scale, pixelRatio: 1 })
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}
