import { randomBytes } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { ApplyOp, ShapeSpec } from '../shared/protocol.ts'
import { applyOps, board, boardImage, boardText, browserConnected, ids, latestTurn, nextTurn, readTurn, readTurnImage, send, type Turn } from './state.ts'

const COLORS = ['black', 'grey', 'light-violet', 'violet', 'blue', 'light-blue', 'yellow', 'orange', 'green', 'light-green', 'light-red', 'red', 'white'] as const
const GEOS = ['rectangle', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'octagon', 'star', 'rhombus', 'rhombus-2', 'oval', 'trapezoid', 'arrow-right', 'arrow-left', 'arrow-up', 'arrow-down', 'x-box', 'check-box', 'heart', 'cloud'] as const
const FILLS = ['none', 'semi', 'solid', 'pattern', 'fill', 'lined-fill'] as const
const DASHES = ['draw', 'solid', 'dashed', 'dotted'] as const
const SIZES = ['s', 'm', 'l', 'xl'] as const

const point = z.object({ x: z.number(), y: z.number() })
const end = z.union([z.string().describe('a short id like "s3", or a ref from this call'), point])

const shapeSpec = z.object({
  ref: z.string().optional().describe('A name for this shape within this call, so an arrow in the same call can point to it.'),
  type: z.enum(['geo', 'text', 'note', 'arrow', 'frame']).describe('geo = box/ellipse/etc., note = sticky note, frame = titled container'),
  geo: z.enum(GEOS).optional().describe('For type geo. Default rectangle.'),
  x: z.number().optional().describe('Page x of the top-left corner. Not used for arrows.'),
  y: z.number().optional(),
  w: z.number().optional().describe('Width. geo default 160, frame default 400.'),
  h: z.number().optional().describe('Height. geo default 80, frame default 300.'),
  text: z.string().optional().describe('Label (geo, note, arrow), content (text) or title (frame).'),
  color: z.enum(COLORS).optional(),
  fill: z.enum(FILLS).optional(),
  dash: z.enum(DASHES).optional(),
  size: z.enum(SIZES).optional().describe('Stroke and font size.'),
  from: end.optional().describe('For arrows: start shape or point.'),
  to: end.optional().describe('For arrows: end shape or point.'),
})

const patchSpec = z.object({
  id: z.string().describe('short id, e.g. "s3"'),
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  text: z.string().optional(),
  geo: z.enum(GEOS).optional(),
  color: z.enum(COLORS).optional(),
  fill: z.enum(FILLS).optional(),
  dash: z.enum(DASHES).optional(),
  size: z.enum(SIZES).optional(),
})

const text = (t: string) => ({ type: 'text' as const, text: t })
const image = (png: string) => ({ type: 'image' as const, data: png, mimeType: 'image/png' })
const fail = (e: unknown) => ({ content: [text(`Error: ${(e as Error).message}`)], isError: true })

function resolve(short: string): string {
  const long = ids.long(short)
  if (!long) throw new Error(`unknown shape id "${short}"`)
  if (!board.has(long)) throw new Error(`${short} is not on the board (it was deleted); call get_board for the current shapes`)
  return long
}

function turnContent(t: Turn) {
  const png = t.hasImage ? readTurnImage(t.n) : undefined
  return { content: png ? [text(t.text), image(png)] : [text(t.text)] }
}

const INSTRUCTIONS = `A shared tldraw whiteboard. The user talks and draws at the same time; each "turn" is one push-to-talk recording.
A turn gives an interleaved timeline of speech and board changes, and the net change. Words like "this" or "here" usually refer to the change next to them in the timeline.
Shapes have short ids (s1, s2, …) that stay stable for the life of the board; use them in your replies and tool calls.
Usual loop: call wait_for_turn, read it, answer the user in your reply (and draw with create_shapes if it helps), then call wait_for_turn again.
Coordinates are page coordinates; y grows downward. Look at get_board before you place new shapes so they do not overlap.`

export function buildMcpServer() {
  const server = new McpServer({ name: 'talk-and-draw', version: '0.1.0' }, { instructions: INSTRUCTIONS })

  server.registerTool(
    'wait_for_turn',
    {
      description: 'Wait for the next turn the user records (speech + drawing), and return it. Returns immediately if an unread turn exists. Returns "no new turn" on timeout; then call it again.',
      inputSchema: { timeout_seconds: z.number().min(1).max(3600).optional().describe('Default 240.') },
    },
    async ({ timeout_seconds }, extra) => {
      const t = await nextTurn((timeout_seconds ?? 240) * 1000, extra.signal)
      if (!t) return { content: [text(`No new turn yet (latest turn: ${latestTurn()}). Call wait_for_turn again to keep listening.`)] }
      return turnContent(t)
    },
  )

  server.registerTool(
    'get_turn',
    {
      description: 'Read an earlier turn again by its number.',
      inputSchema: { n: z.number().int().min(1) },
    },
    async ({ n }) => {
      const t = readTurn(n)
      return t ? turnContent(t) : fail(new Error(`no turn ${n} (latest: ${latestTurn()})`))
    },
  )

  server.registerTool(
    'get_board',
    {
      description: 'The full current board as text: one line per shape with short id, kind, label, position and size. Use it to resync, or before you place shapes.',
      inputSchema: {},
    },
    async () => ({
      content: [text(`${boardText()}\n\n(latest turn: ${latestTurn()}; whiteboard ${browserConnected() ? 'open' : 'NOT open'} in a browser)`)],
    }),
  )

  server.registerTool(
    'get_board_image',
    {
      description: 'A PNG of the board, or of some shapes. Use it for freehand drawings, which the text form cannot show.',
      inputSchema: { ids: z.array(z.string()).optional().describe('Short ids to include. Default: the whole page.') },
    },
    async ({ ids: shorts }) => {
      try {
        const { png } = await boardImage(shorts?.map(resolve))
        return png ? { content: [image(png)] } : { content: [text('(the board is empty)')] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'create_shapes',
    {
      description: 'Draw shapes on the board: boxes, ellipses, text, sticky notes, frames, and arrows between shapes. Returns the short id of each new shape. Arrows bind to shapes, so they follow when shapes move.',
      inputSchema: { shapes: z.array(shapeSpec).min(1) },
    },
    async ({ shapes }) => {
      try {
        const refs = new Map<string, string>() // ref -> tldraw id
        const ops: ApplyOp[] = shapes.map((s) => {
          const id = `shape:claude_${randomBytes(6).toString('hex')}`
          if (s.ref) refs.set(s.ref, id)
          ids.short(id) // number new shapes in the order Claude listed them
          return { op: 'create', id, spec: s as ShapeSpec }
        })
        const fix = (e: ShapeSpec['from']) => (typeof e === 'string' ? (refs.get(e) ?? resolve(e)) : e)
        for (const o of ops) if (o.op === 'create' && o.spec.type === 'arrow') {
          o.spec = { ...o.spec, from: fix(o.spec.from), to: fix(o.spec.to) }
        }
        await applyOps(ops)
        const lines = ops.map((o, i) => `${ids.short(o.id)}${shapes[i].ref ? ` (ref ${shapes[i].ref})` : ''}`)
        return { content: [text(`Created: ${lines.join(', ')}`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'update_shapes',
    {
      description: 'Move, resize, relabel or restyle shapes by short id.',
      inputSchema: { updates: z.array(patchSpec).min(1) },
    },
    async ({ updates }) => {
      try {
        const ops: ApplyOp[] = updates.map(({ id, ...patch }) => ({ op: 'update', id: resolve(id), patch }))
        await applyOps(ops)
        return { content: [text(`Updated: ${updates.map((u) => u.id).join(', ')}`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'delete_shapes',
    {
      description: 'Delete shapes by short id.',
      inputSchema: { ids: z.array(z.string()).min(1) },
    },
    async ({ ids: shorts }) => {
      try {
        await applyOps(shorts.map((s) => ({ op: 'delete', id: resolve(s) })))
        return { content: [text(`Deleted: ${shorts.join(', ')}`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'say',
    {
      description: 'Show a short message in a panel on the whiteboard, so the user sees it without looking at the terminal.',
      inputSchema: { text: z.string() },
    },
    async ({ text: t }) => {
      send({ type: 'say', text: t })
      return { content: [text(browserConnected() ? 'shown' : 'whiteboard not open; message not shown')] }
    },
  )

  return server
}
