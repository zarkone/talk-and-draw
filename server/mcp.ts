import { randomBytes } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { ApplyOp, ShapeSpec } from '../shared/protocol.ts'
import { EDGE_STYLES, layoutDiagram, NODE_KINDS } from './layout.ts'
import { MARK_TYPES, markSpecs } from './marks.ts'
import { activeAgent, attach, detach, getAgent } from './agents.ts'
import { layoutSequence, layoutTable, MESSAGE_STYLES } from './structures.ts'
import { CUSTOM_GEOS } from '../shared/protocol.ts'
import { view, playFlow, applyOps, board, boardImage, boardText, browserConnected, ids, latestTurn, nextTurn, pageOp, readTurn, readTurnImage, send, shortLabels, zoomTo, type Turn } from './state.ts'

const COLORS = ['black', 'grey', 'light-violet', 'violet', 'blue', 'light-blue', 'yellow', 'orange', 'green', 'light-green', 'light-red', 'red', 'white'] as const
const GEOS = ['rectangle', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'octagon', 'star', 'rhombus', 'rhombus-2', 'oval', 'trapezoid', 'arrow-right', 'arrow-left', 'arrow-up', 'arrow-down', 'x-box', 'check-box', 'heart', 'cloud', ...CUSTOM_GEOS] as const
const FILLS = ['none', 'semi', 'solid', 'pattern', 'fill', 'lined-fill'] as const
const DASHES = ['draw', 'solid', 'dashed', 'dotted'] as const
const SIZES = ['s', 'm', 'l', 'xl'] as const
const HEADS = ['arrow', 'triangle', 'square', 'dot', 'pipe', 'diamond', 'inverted', 'bar', 'none'] as const
const SIDES = ['top', 'bottom', 'left', 'right', 'center'] as const

/** Arrow style fields: the same in create_shapes and update_shapes. */
const arrowStyle = {
  bend: z.number().optional().describe('Arrows: how far (px) the middle bulges sideways. 0 = straight. Positive bulges to the right of the direction of travel (a left-to-right arrow bulges down), negative to the left.'),
  start_head: z.enum(HEADS).optional().describe('Arrows: head at the start. Default none.'),
  end_head: z.enum(HEADS).optional().describe('Arrows: head at the end. Default arrow. none + none = a plain connector.'),
  kind: z.enum(['arc', 'elbow']).optional().describe('Arrows: arc (straight or bent) or elbow (right angles). Default arc.'),
  label_pos: z.number().min(0).max(1).optional().describe('Arrows: where the label sits along the arrow, 0 = start, 1 = end. Default 0.5.'),
}

const point = z.object({ x: z.number(), y: z.number() })
const end = z.union([z.string().describe('a short id like "s3", or a ref from this call'), point])

const shapeSpec = z.object({
  ref: z.string().optional().describe('A name for this shape within this call, so an arrow in the same call can point to it.'),
  type: z.enum(['geo', 'text', 'note', 'arrow', 'frame', 'line', 'stroke']).describe('geo = box/ellipse/etc., note = sticky note, frame = titled container, line = a clean path through points, stroke = a hand-drawn pen stroke through points (give points every ~5px)'),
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
  align: z.enum(['start', 'middle', 'end']).optional().describe('geo: horizontal label position.'),
  valign: z.enum(['start', 'middle', 'end']).optional().describe('geo: vertical label position.'),
  from_side: z.enum(SIDES).optional().describe('Arrows: attach the start to this side of the "from" shape. Default center (tldraw picks the edge).'),
  to_side: z.enum(SIDES).optional().describe('Arrows: attach the end to this side of the "to" shape.'),
  ...arrowStyle,
  points: z.array(point).optional().describe('For lines: page points, at least 2.'),
  smooth: z.boolean().optional().describe('For lines: true (default) = a smooth curve through the points; false = straight segments.'),
  closed: z.boolean().optional().describe('For strokes: a closed loop.'),
  highlight: z.boolean().optional().describe('For strokes: the highlighter pen (wide, see-through).'),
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
  ...arrowStyle,
})

const text = (t: string) => ({ type: 'text' as const, text: t })
const image = (png: string) => ({ type: 'image' as const, data: png, mimeType: 'image/png' })
const fail = (e: unknown) => ({ content: [text(`Error: ${(e as Error).message}`)], isError: true })

function resolve(short: string): string {
  const long = ids.long(short)
  if (!long) throw new Error(`unknown shape id "${short}"`)
  if (!board.has(long)) throw new Error(`${short} is not on the current page (deleted, or on another page); call get_board for the current shapes`)
  return long
}

function turnContent(t: Turn) {
  const png = t.hasImage ? readTurnImage(t.n) : undefined
  return { content: png ? [text(t.text), image(png)] : [text(t.text)] }
}

/** The page area a list of specs covers (arrows count by their point ends only). */
function specBounds(specs: ShapeSpec[]) {
  const xs: number[] = [], ys: number[] = []
  const add = (x: number, y: number) => (xs.push(x), ys.push(y))
  for (const s of specs) {
    if (s.points) s.points.forEach((p) => add(p.x, p.y))
    else if (s.type === 'arrow') for (const e of [s.from, s.to]) { if (e && typeof e !== 'string') add(e.x, e.y) }
    else if (s.x !== undefined && s.y !== undefined) {
      const w = s.w ?? (s.type === 'text' ? (s.text ?? '').length * 10 + 16 : 160), h = s.h ?? (s.type === 'text' ? 30 : 80)
      add(s.x, s.y), add(s.x + w, s.y + h)
    }
  }
  if (!xs.length) return { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.min(...xs), y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * Where a drawing of size w×h goes: `at` if given; else the first free spot inside the
 * user's view (scanned top-left first, 60px clear of other shapes); else right of the page content.
 */
function findSpot(w: number, h: number, at?: { x: number; y: number }) {
  if (at) return at
  const taken = [...board.values()].filter((r) => r.typeName === 'shape' && r._b).map((r) => r._b!)
  const M = 60
  if (view) {
    for (let y = view.y + M; y + h <= view.y + view.h - M / 2; y += 40) {
      for (let x = view.x + M; x + w <= view.x + view.w - M; x += 40) {
        const box = { x: x - M, y: y - M, w: w + 2 * M, h: h + 2 * M }
        if (!taken.some((t) => overlaps(box, t))) return { x, y }
      }
    }
  }
  return taken.length ? { x: Math.max(...taken.map((b) => b.x + b.w)) + 200, y: Math.min(...taken.map((b) => b.y)) } : { x: 0, y: 0 }
}

/** Move specs that were laid out at (0,0) so their top-left corner is at a free spot. */
function place<T extends { specs: ShapeSpec[] }>(laid: T, at?: { x: number; y: number }): T & { bounds: { x: number; y: number; w: number; h: number } } {
  const b = specBounds(laid.specs)
  const o = findSpot(b.w, b.h, at)
  const dx = o.x - b.x, dy = o.y - b.y
  const mv = (p: { x: number; y: number }) => ({ x: p.x + dx, y: p.y + dy })
  const specs = laid.specs.map((s) => ({
    ...s,
    ...(s.x !== undefined ? { x: s.x + dx } : {}),
    ...(s.y !== undefined ? { y: s.y + dy } : {}),
    ...(s.points ? { points: s.points.map(mv) } : {}),
    ...(s.type === 'arrow' && s.from && typeof s.from !== 'string' ? { from: mv(s.from) } : {}),
    ...(s.type === 'arrow' && s.to && typeof s.to !== 'string' ? { to: mv(s.to) } : {}),
  }))
  return { ...laid, specs, bounds: { x: o.x, y: o.y, w: b.w, h: b.h } }
}

/**
 * Create laid-out shapes. Arrow ends may be refs from the same list or short ids.
 * Moves the user's view to them, and returns one "ref = sN" line per shape.
 */
async function createAll(specs: ShapeSpec[], refNames: string[]): Promise<string[]> {
  const refs = new Map<string, string>()
  const ops: ApplyOp[] = specs.map((spec) => {
    const id = `shape:claude_${randomBytes(6).toString('hex')}`
    if (spec.ref) refs.set(spec.ref, id)
    ids.short(id)
    return { op: 'create', id, spec }
  })
  const fix = (e: ShapeSpec['from']) => (typeof e === 'string' ? (refs.get(e) ?? resolve(e)) : e)
  for (const o of ops) if (o.op === 'create' && o.spec.type === 'arrow') o.spec = { ...o.spec, from: fix(o.spec.from), to: fix(o.spec.to) }
  await applyOps(ops)
  // Move the user's view only when the drawing is not already in it.
  const b = specBounds(specs)
  const seen = view && b.x >= view.x && b.y >= view.y && b.x + b.w <= view.x + view.w && b.y + b.h <= view.y + view.h
  if (!seen) await zoomTo(ops.map((o) => o.id)).catch(() => {})
  return ops.map((o, i) => {
    const spec = specs[i]
    const ends = spec.type === 'arrow' && typeof spec.from === 'string' && typeof spec.to === 'string' ? ` ${spec.from}→${spec.to}` : ''
    return `${refNames[i]}${ends} = ${ids.short(o.id)}`
  })
}

const INSTRUCTIONS = `A shared tldraw whiteboard. The user talks and draws at the same time; each "turn" is one push-to-talk recording.
A turn gives an interleaved timeline of speech and board changes, and the net change. Words like "this" or "here" usually refer to the change next to them in the timeline.
Shapes have short ids (s1, s2, …) that stay stable for the life of the board; use them in your replies and tool calls.
Start with attach (a name, project, branch, one line about the task); the user picks which attached agent gets their turns.
Usual loop: call wait_for_turn with your agent name, read it, answer the user in your reply (and draw with create_shapes if it helps), then call wait_for_turn again.
Coordinates are page coordinates; y grows downward. Look at get_board before you place new shapes so they do not overlap; it also gives the user's view (the page area they see), so put new things there.
In a turn, "☞ points at s7" means the pointer rested on s7 (pointing without drawing); "⌁ laser …" is a laser-pointer gesture. Both explain "this" and "here" like drawing does.
For diagrams with more than 3 boxes, use create_diagram: it lays them out and draws component kinds (database, queue, cache, …) as their own outlines.
Freehand strokes come with a reading of their form and what they touch (e.g. "freehand circle around s12, s13", "freehand arrow from s4 pointing at s9") and their path; the path starts where the pen went down. The reading is a guess from geometry: check it against the words and, when unsure, the image.`

export function buildMcpServer() {
  const server = new McpServer({ name: 'talk-and-draw', version: '0.1.0' }, { instructions: INSTRUCTIONS })

  server.registerTool(
    'attach',
    {
      description: [
        'Attach this session to the board, before the first wait_for_turn. The board lists attached agents, and the user picks the one',
        'that gets their turns. Give a name that tells sessions apart (e.g. "anysync-crdt", "ui-review"), and fill in project, branch and',
        'about from what you know (git branch, repo directory, the task). Call it again to update the fields.',
      ].join(' '),
      inputSchema: {
        name: z.string().min(1).max(40).describe('Short, unique among your sessions. Use the same name in wait_for_turn.'),
        project: z.string().optional().describe('Repository or project, e.g. the repo directory name.'),
        branch: z.string().optional().describe('Git branch.'),
        about: z.string().max(120).optional().describe('One line: what this session works on.'),
      },
    },
    async (info) => {
      const a = attach(info, latestTurn())
      const act = activeAgent()?.name
      return { content: [text(`Attached as "${a.name}". ${act === a.name ? 'The user\'s turns come to you.' : `The user's turns go to "${act}" now; they can pick you in the board.`} Call wait_for_turn with agent "${a.name}".`)] }
    },
  )

  server.registerTool(
    'detach',
    {
      description: 'Remove this session from the board\'s agent list, e.g. when the user tells you to stop listening.',
      inputSchema: { agent: z.string() },
    },
    async ({ agent }) => ({ content: [text(detach(agent) ? `"${agent}" detached.` : `no agent "${agent}"`)] }),
  )

  server.registerTool(
    'wait_for_turn',
    {
      description: [
        'Wait for the next turn the user records (speech + drawing) for this agent, and return it. Call attach first.',
        'Only turns recorded while the user had picked this agent arrive here. Returns immediately if one is waiting.',
        'Returns "no new turn" on timeout; then call it again.',
      ].join(' '),
      inputSchema: {
        agent: z.string().describe('The name you attached with.'),
        after: z.number().int().min(0).optional().describe('The number of the last turn you received ([turn N, …]). A lost answer is then sent again. Omit on the first call.'),
        timeout_seconds: z.number().min(1).max(3600).optional().describe('Default 240.'),
      },
    },
    async ({ agent, after, timeout_seconds }, extra) => {
      // Attach on the fly, so a session that lost its registration (server restart, old data) keeps working.
      const a = getAgent(agent) ?? attach({ name: agent }, latestTurn())
      const t = await nextTurn(a, (timeout_seconds ?? 240) * 1000, extra.signal, after)
      if (t === 'superseded') return { content: [text('A newer wait_for_turn call from this agent took over; this one ended.')] }
      if (!t) {
        const act = activeAgent()?.name
        const note = act && act !== agent ? ` The user has picked "${act}", so turns go there.` : ''
        return { content: [text(`No new turn yet (latest turn: ${latestTurn()}).${note} Call wait_for_turn again to keep listening.`)] }
      }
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
      description: 'A PNG of what the user sees (default), of the whole page, of some shapes, or of a page area. Purple badges show short ids (a stroke\'s badge sits where it starts). Use it for freehand drawings and handwriting.',
      inputSchema: {
        ids: z.array(z.string()).optional().describe('Short ids to include. Default: the whole page.'),
        area: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional().describe('Crop to this page area (sharper than the whole page).'),
        badges: z.boolean().optional().describe('Default true.'),
        whole_page: z.boolean().optional().describe('The whole page, not only what the user sees.'),
      },
    },
    async ({ ids: shorts, area, badges, whole_page }) => {
      try {
        // With no ids and no area: the user's view, unless asked for the whole page.
        const bounds = area ?? (!shorts && !whole_page && view ? { x: view.x, y: view.y, w: view.w, h: view.h } : undefined)
        const { png } = await boardImage({ ids: shorts?.map(resolve), bounds, labels: badges === false ? undefined : shortLabels() })
        return png ? { content: [image(png)] } : { content: [text('(the board is empty)')] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'create_shapes',
    {
      description: [
        'Draw shapes on the board: boxes, ellipses, text, sticky notes, frames, lines, and arrows between shapes. Returns the short id of each new shape.',
        'Arrows bind to shapes, so they follow when shapes move. Arrow style: dash dashed = async/optional, end_head none = plain connector, start_head + end_head = two-way,',
        'kind elbow = right-angle routing, bend = a curve (use it to go around shapes or to separate two arrows between the same shapes; ±40 is a gentle curve),',
        'from_side/to_side pin the ends to a side, label_pos moves the label along the arrow.',
        'Lines: points in page coordinates, smooth by default (a cubic spline through the points): use them for loops, brackets, underlines and sketches.',
      ].join(' '),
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
      description: 'Move, resize, relabel or restyle shapes by short id. Arrows also take bend, start_head, end_head, kind and label_pos.',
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
    'create_diagram',
    {
      description: [
        'Draw a whole diagram at once: components, connections and boundaries. The server lays it out (layered, left to right or top down),',
        'sizes each component for its label, and places it in free space inside the user\'s view (else right of the page content; or at "at").',
        'Prefer this to create_shapes for anything with more than 3 boxes. Returns the short id of every node, group and edge.',
        'Kinds draw as their own outlines: service = box, worker = stacked boxes (many instances), database = cylinder, cache = box with a bolt,',
        'queue = box with message slots (queues, logs, topics), storage = bucket (object/file storage), client = browser window, user = person,',
        'gateway = hexagon, balancer = diamond, external = cloud (third-party systems), box = plain box. Each kind has a default color.',
        'Edge styles: sync = solid arrow (a call), async = dashed arrow (events, messages), two-way = heads at both ends, plain = no heads.',
        'Edges between the same two nodes are bent apart (e.g. request and response). Groups draw as dashed boundaries with a title (a service boundary, a network, a team).',
      ].join(' '),
      inputSchema: {
        direction: z.enum(['right', 'down']).optional().describe('Flow direction. Default right.'),
        nodes: z.array(z.object({
          id: z.string().describe('Your name for the node, used by edges.'),
          label: z.string().describe('Short: 1–3 words.'),
          detail: z.string().optional().describe('An optional second line: a few words (tech, role).'),
          kind: z.enum(NODE_KINDS).optional().describe('Default service.'),
          color: z.enum(COLORS).optional(),
          group: z.string().optional().describe('The id of a group this node is inside.'),
        })).min(1),
        edges: z.array(z.object({
          from: z.string().describe('A node id, or a short id of a shape already on the board.'),
          to: z.string(),
          label: z.string().optional().describe('1–3 words.'),
          style: z.enum(EDGE_STYLES).optional().describe('Default sync.'),
          color: z.enum(COLORS).optional(),
        })).optional(),
        groups: z.array(z.object({ id: z.string(), label: z.string(), color: z.enum(COLORS).optional() })).optional(),
        at: point.optional().describe('Top-left corner. Default: free space in the user\'s view.'),
        new_page: z.string().optional().describe('Create a page with this title first and draw there.'),
      },
    },
    async ({ direction, nodes, edges, groups, at, new_page }) => {
      try {
        if (new_page) await pageOp({ create: new_page })
        const isExisting = (id: string) => /^s\d+$/.test(id) && !!ids.long(id) && board.has(ids.long(id)!)
        const placed = place(layoutDiagram({ direction, nodes, edges, groups }, 0, 0, isExisting), at)
        const lines = await createAll(placed.specs, placed.refs)
        const b = placed.bounds
        return { content: [text(`Drew ${nodes.length} nodes at (${Math.round(b.x)},${Math.round(b.y)}) ${Math.round(b.w)}×${Math.round(b.h)}:\n${lines.join('\n')}`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'create_sequence',
    {
      description: [
        'Draw a sequence diagram: participants in a row, a dashed lifeline under each, and the messages as arrows from top to bottom, numbered.',
        'Use it for protocols, request flows over time, handshakes, retries: anything where the order of messages is the point.',
        'Message styles: sync = a call (solid, filled head), async = a message nobody waits for (solid, open head), reply = a response (dashed).',
        'A message from a participant to itself draws a small loop. Placed in free space in the user\'s view (or at "at"). Returns short ids.',
      ].join(' '),
      inputSchema: {
        participants: z.array(z.object({
          id: z.string(), label: z.string().describe('1–3 words.'),
          kind: z.enum(NODE_KINDS).optional().describe('The same kinds as create_diagram. Default service.'),
          color: z.enum(COLORS).optional(),
        })).min(1),
        messages: z.array(z.object({
          from: z.string(), to: z.string(), label: z.string().describe('A few words: the call or the message.'),
          style: z.enum(MESSAGE_STYLES).optional().describe('Default sync.'),
          color: z.enum(COLORS).optional(),
        })).min(1),
        numbered: z.boolean().optional().describe('Prefix messages with 1., 2., … Default true.'),
        at: point.optional(),
        new_page: z.string().optional(),
      },
    },
    async ({ participants, messages, numbered, at, new_page }) => {
      try {
        if (new_page) await pageOp({ create: new_page })
        const { specs, refs } = place(layoutSequence({ participants, messages, numbered }, 0, 0), at)
        const lines = await createAll(specs, refs)
        return { content: [text(`Drew a sequence of ${messages.length} messages:\n${lines.join('\n')}`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'create_table',
    {
      description: [
        'Draw a table: a titled frame with one box per cell. Use it for records, structs, wire formats, DB rows, config, comparisons.',
        'Each cell is its own shape, so you can point an arrow or a mark at one field. Placed in free space in the user\'s view (or at "at").',
        'Returns the short id of the frame and of every cell ("row 2/1" = row 2, column 1).',
      ].join(' '),
      inputSchema: {
        title: z.string(),
        columns: z.array(z.string()).optional().describe('Header row, e.g. ["field", "type", "note"].'),
        rows: z.array(z.array(z.string())).min(1).describe('Short cells: a name, a type, a few words.'),
        color: z.enum(COLORS).optional().describe('Header color. Default grey.'),
        at: point.optional(),
        new_page: z.string().optional(),
      },
    },
    async ({ title, columns, rows, color, at, new_page }) => {
      try {
        if (new_page) await pageOp({ create: new_page })
        const { specs, refs } = place(layoutTable({ title, columns, rows, color }, 0, 0), at)
        const lines = await createAll(specs, refs)
        return { content: [text(`Drew table "${title}":\n${lines.join('\n')}`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'mark',
    {
      description: [
        'Mark shapes on the board with pen strokes, without changing them: the way a person marks up a diagram while talking.',
        'encircle = a loop around one or more shapes ("these belong together"); underline; strike = a line through (wrong, removed);',
        'cross = an X over it (do not do this, gone); tick = a ✓ by its corner (yes, done); bracket = a bracket along one side of several shapes,',
        'with a label (one transaction, one deploy unit); highlight = a highlighter pass over it (look here); callout = a short text off to one side with',
        'a curved arrow to the shape (needs label); steps = numbered discs 1, 2, 3… on the given arrows or shapes, in the order given (the order of a flow).',
        'Defaults: violet, red for strike/cross, green for tick, yellow for highlight.',
        'Returns the short ids of the marks, so you can delete them later.',
      ].join(' '),
      inputSchema: {
        marks: z.array(z.object({
          type: z.enum(MARK_TYPES),
          ids: z.array(z.string()).min(1).describe('Short ids of the shapes to mark. Most marks cover all of them as one area.'),
          label: z.string().optional().describe('A few words next to the mark.'),
          color: z.enum(COLORS).optional(),
          side: z.enum(['left', 'right', 'top', 'bottom']).optional().describe('bracket and callout: which side. Default right.'),
        })).min(1),
      },
    },
    async ({ marks }) => {
      try {
        const ops: ApplyOp[] = []
        const lines: string[] = []
        // Labels avoid what is on the page, and each other.
        const occupied = [...board.values()].filter((r) => r.typeName === 'shape' && r._b && r.type !== 'frame').map((r) => r._b!)
        for (const m of marks) {
          const targets = m.ids.map(resolve)
          const boxes = targets.map((t) => board.get(t)?._b).filter((b) => !!b)
          if (!boxes.length) throw new Error(`no bounds for ${m.ids.join(', ')}`)
          const seed = randomBytes(4).toString('hex')
          // Steps: a disc on each target; on an arrow with a label, nearer its start, so the label stays readable.
          const specs: ShapeSpec[] = m.type === 'steps'
            ? targets.map((t, i) => ({ type: 'badge' as const, on: t, t: board.get(t)?._text ? 0.2 : 0.5, text: String(i + 1), color: m.color }))
            : markSpecs({ ...m, targets }, boxes, seed, occupied)
          const refs = new Map<string, string>()
          const made: string[] = []
          for (const spec of specs) {
            const id = `shape:claude_${randomBytes(6).toString('hex')}`
            if (spec.ref) refs.set(spec.ref, id)
            made.push(ids.short(id))
            ops.push({ op: 'create', id, spec: { ...spec, ref: undefined } })
          }
          // Arrow ends: a ref from this mark, or a target's tldraw id.
          for (const o of ops.slice(-specs.length)) {
            if (o.op === 'create' && o.spec.type === 'arrow') {
              const fix = (e: ShapeSpec['from']) => (typeof e === 'string' ? (refs.get(e) ?? e) : e)
              o.spec = { ...o.spec, from: fix(o.spec.from), to: fix(o.spec.to) }
            }
          }
          lines.push(`${m.type} ${m.ids.join(', ')}: ${made.join(', ')}`)
        }
        await applyOps(ops)
        return { content: [text(lines.join('\n'))] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'new_page',
    {
      description: 'Create a page and switch the board (and the user\'s view) to it. Use one page per topic, so one page does not grow into a mess. Short ids stay unique across pages.',
      inputSchema: { title: z.string().min(1) },
    },
    async ({ title }) => {
      try {
        const r = await pageOp({ create: title })
        return { content: [text(`Now on page "${r.page.current.name}" (pages: ${r.page.all.map((p) => p.name).join(', ')})`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'go_to_page',
    {
      description: 'Switch the board (and the user\'s view) to another page by its title. get_board then shows that page.',
      inputSchema: { title: z.string().min(1) },
    },
    async ({ title }) => {
      try {
        const r = await pageOp({ go: title })
        return { content: [text(`Now on page "${r.page.current.name}". Call get_board to see it.`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'zoom_to',
    {
      description: 'Move the user\'s view to some shapes, e.g. the part of a diagram you are explaining. Without ids: show the whole page.',
      inputSchema: { ids: z.array(z.string()).optional() },
    },
    async ({ ids: shorts }) => {
      try {
        await zoomTo(shorts?.map(resolve))
        return { content: [text('done')] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'play_flow',
    {
      description: [
        'Walk the user through a path on the board, step by step: each step outlines its shapes, runs a laser dot along its arrows',
        '(start to end, so the direction shows) or around its other shapes, and shows its text as a caption ("2/5 · …").',
        'Nothing on the board changes. Use it to explain a request path, a failure, a pattern: after you draw, or on the user\'s own diagram.',
        'Returns when the flow is over (about steps × step_ms).',
      ].join(' '),
      inputSchema: {
        steps: z.array(z.object({
          ids: z.array(z.string()).min(1).describe('Short ids: usually one arrow, or an arrow and the shape it reaches.'),
          say: z.string().describe('The caption for this step: one short sentence.'),
        })).min(1).max(20),
        step_ms: z.number().min(800).max(10000).optional().describe('Time per step. Default 2500.'),
      },
    },
    async ({ steps, step_ms }) => {
      try {
        const resolved = steps.map((st) => ({ ids: st.ids.map(resolve), say: st.say }))
        await playFlow(resolved, step_ms ?? 2500)
        return { content: [text(`Played ${steps.length} steps.`)] }
      } catch (e) {
        return fail(e)
      }
    },
  )

  server.registerTool(
    'say',
    {
      description: 'Show a short message in a panel on the whiteboard, so the user sees it without looking at the terminal.',
      inputSchema: { text: z.string(), agent: z.string().optional().describe('Your agent name: the panel shows it.') },
    },
    async ({ text: t, agent }) => {
      send({ type: 'say', text: t, from: agent })
      return { content: [text(browserConnected() ? 'shown' : 'whiteboard not open; message not shown')] }
    },
  )

  return server
}
