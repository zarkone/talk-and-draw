// play_flow: walk the user through a path on the board, one step at a time.
// Nothing here changes the document: hinting and laser scribbles are view state.

import { getArrowInfo, type Editor, type TLShapeId } from 'tldraw'

export interface FlowStep {
  ids: string[]
  say: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Points along a shape: an arrow from its start to its end; anything else, a loop around it. */
function pathOf(editor: Editor, id: TLShapeId): { x: number; y: number }[] {
  const shape = editor.getShape(id)
  if (!shape) return []
  const info = shape.type === 'arrow' ? getArrowInfo(editor, shape as any) : undefined
  if (info) {
    const m = editor.getShapePageTransform(shape)
    const S = m.applyToPoint(info.start.point), E = m.applyToPoint(info.end.point)
    const M = 'middle' in info ? m.applyToPoint(info.middle) : { x: (S.x + E.x) / 2, y: (S.y + E.y) / 2 }
    // The quadratic curve through start, middle and end follows the arrow's arc closely enough.
    const C = { x: 2 * M.x - (S.x + E.x) / 2, y: 2 * M.y - (S.y + E.y) / 2 }
    return Array.from({ length: 31 }, (_, i) => {
      const t = i / 30
      return { x: (1 - t) ** 2 * S.x + 2 * t * (1 - t) * C.x + t * t * E.x, y: (1 - t) ** 2 * S.y + 2 * t * (1 - t) * C.y + t * t * E.y }
    })
  }
  const b = editor.getShapePageBounds(id)
  if (!b) return []
  const rx = b.w / 2 + 14, ry = b.h / 2 + 14
  return Array.from({ length: 41 }, (_, i) => {
    const a = -Math.PI / 2 + (i / 40) * Math.PI * 2.1
    return { x: b.center.x + rx * Math.cos(a), y: b.center.y + ry * Math.sin(a) }
  })
}

/** Run the laser along a path in `ms` milliseconds. */
async function laser(editor: Editor, pts: { x: number; y: number }[], ms: number) {
  if (pts.length < 2) return
  const item = editor.scribbles.addScribble({ color: 'laser', opacity: 0.8, size: 8, delay: 600, shrink: 0.05, taper: true })
  const per = ms / pts.length
  for (const p of pts) {
    editor.scribbles.addPoint(item.id, p.x, p.y)
    await sleep(per)
  }
  editor.scribbles.stop(item.id)
}

/** Play the steps. `caption` shows the step text to the user. */
export async function playFlow(editor: Editor, steps: FlowStep[], stepMs: number, caption: (text: string | undefined) => void) {
  try {
    for (const [i, step] of steps.entries()) {
      const ids = step.ids.filter((id) => editor.getShape(id as TLShapeId)) as TLShapeId[]
      caption(`${i + 1}/${steps.length} · ${step.say}`)
      editor.setHintingShapes(ids)
      // Keep the step in view: move only when part of it is outside the viewport.
      const view = editor.getViewportPageBounds()
      const out = ids.some((id) => {
        const b = editor.getShapePageBounds(id)
        return b && !view.contains(b)
      })
      if (out) editor.zoomToBounds(editor.getShapesPageBounds(ids)!, { inset: 120, targetZoom: editor.getZoomLevel(), animation: { duration: 300 } })
      const started = Date.now()
      // Arrows first-to-last, in the order given: the laser shows the direction of the flow.
      for (const id of ids) await laser(editor, pathOf(editor, id), Math.min(900, stepMs / Math.max(1, ids.length) - 100))
      await sleep(Math.max(0, stepMs - (Date.now() - started)))
    }
  } finally {
    editor.setHintingShapes([])
    setTimeout(() => caption(undefined), 3000)
  }
}
