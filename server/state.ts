import fs from 'node:fs'
import path from 'node:path'
import type { WebSocket } from 'ws'
import type { ApplyOp, BoardRecord, Box, BrowserToServer, ImageParams, PageInfo, ServerToBrowser, TurnUpload, View } from '../shared/protocol.ts'
import { describeBoard, netDiff, timeline, type Word } from './describe.ts'
import { activeAgent, agentList, getAgent, loadAgents, onAgentsChange, select, detach, setCursor, touch, type Agent } from './agents.ts'
import { IdMap } from './ids.ts'
import { transcribe } from './transcribe.ts'

export const DATA = path.resolve(process.env.DATA_DIR ?? 'data')
const TURNS = path.join(DATA, 'turns')
fs.mkdirSync(TURNS, { recursive: true })

export const ids = new IdMap(path.join(DATA, 'ids.json'))

loadAgents(DATA)
const sendAgents = () => send({ type: 'agents', ...agentList() })
onAgentsChange(sendAgents)
// "Online" fades with time, not only on events: refresh the list now and then.
setInterval(sendAgents, 30_000).unref()

// ---------------------------------------------------------------- board mirror

const BOARD_FILE = path.join(DATA, 'board.json')
export let board = new Map<string, BoardRecord>()
export let page: PageInfo | undefined
/** What the user sees: the page area of their viewport, and the zoom. */
export let view: View | undefined
let boardSaveTimer: NodeJS.Timeout | undefined // declared before the first setBoard call below
if (fs.existsSync(BOARD_FILE)) setBoard(JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8')))

function setBoard(records: BoardRecord[]) {
  board = new Map(records.map((r) => [r.id, r]))
  for (const r of records) if (r.typeName === 'shape') ids.short(r.id) // stable ids in creation order
  clearTimeout(boardSaveTimer)
  boardSaveTimer = setTimeout(() => fs.writeFileSync(BOARD_FILE, JSON.stringify(records)), 500)
}

export function boardText() {
  const head = page ? `Page "${page.current.name}"${page.all.length > 1 ? ` (pages: ${page.all.map((p) => p.name).join(', ')})` : ''}\n` : ''
  return head + (view ? viewText(view, board) + '\n' : '') + describeBoard(board, ids)
}

const intersects = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** One line: the user's view, and the shapes in it. */
export function viewText(v: View, recs: Map<string, BoardRecord>): string {
  const seen = [...recs.values()]
    .filter((r) => r.typeName === 'shape' && r._b && r.type !== 'arrow' && intersects(r._b, v))
    .map((r) => ids.short(r.id))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
  const list = seen.length > 30 ? `${seen.slice(0, 30).join(', ')} and ${seen.length - 30} more` : seen.join(', ') || 'nothing'
  return `User's view: (${v.x},${v.y}) ${v.w}×${v.h} at ${Math.round(v.zoom * 100)}%; in view: ${list}`
}

/** tldraw id -> short id for every shape on the board, for image badges. */
export const shortLabels = () => Object.fromEntries([...board.values()].filter((r) => r.typeName === 'shape').map((r) => [r.id, ids.short(r.id)]))

// ---------------------------------------------------------------- browser link

let browser: WebSocket | undefined
let rpcSeq = 0
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()

export function attachBrowser(ws: WebSocket) {
  browser?.close()
  browser = ws
  queueMicrotask(sendAgents)
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as BrowserToServer
    if (msg.type === 'board') {
      setBoard(msg.records)
      page = msg.page
    } else if (msg.type === 'view') view = msg.view
    else if (msg.type === 'select-agent') select(msg.name)
    else if (msg.type === 'detach-agent') detach(msg.name)
    else if (msg.type === 'rpc-result') {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      // Show Claude short ids, never tldraw's internal ones.
      if (msg.error) p?.reject(new Error(msg.error.replace(/shape:[\w-]+/g, (id) => ids.short(id))))
      else p?.resolve(msg.result)
    }
  })
  ws.on('close', () => {
    if (browser === ws) browser = undefined
  })
}

export function send(msg: ServerToBrowser) {
  browser?.send(JSON.stringify(msg))
}

function rpc<T>(method: 'apply' | 'image' | 'page' | 'camera' | 'play', params: any, timeoutMs = 15000): Promise<T> {
  if (!browser) return Promise.reject(new Error('The whiteboard is not open in a browser. Ask the user to open it.'))
  const id = ++rpcSeq
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`browser did not answer "${method}" in time`))
    }, timeoutMs)
    send({ type: 'rpc', id, method, params } as ServerToBrowser)
  })
}

type BoardResult = { board: BoardRecord[]; page: PageInfo }
const takeBoard = <T extends BoardResult>(r: T) => {
  setBoard(r.board)
  page = r.page
  return r
}

export const applyOps = (ops: ApplyOp[]) => rpc<BoardResult>('apply', { ops }).then(takeBoard)

/** Create a page and switch to it, or switch to an existing page. */
export const pageOp = (p: { create?: string; go?: string }) => rpc<BoardResult>('page', p).then(takeBoard)

/** Move the user's view to some shapes (tldraw ids), or to the whole page. */
export const zoomTo = (longIds?: string[]) => rpc<{ ok: true }>('camera', { ids: longIds })

/** Play a flow on the board: hint each step's shapes and run the laser along them. Resolves when it is over. */
export const playFlow = (steps: { ids: string[]; say: string }[], stepMs: number) =>
  rpc<{ ok: true }>('play', { steps, stepMs }, steps.length * stepMs + 15000)

/** PNG (base64) of the board, of some shapes, or of an area. */
export const boardImage = (p: ImageParams) => rpc<{ png: string | null }>('image', p, 30000)

/** The page area around some strokes, with room for what they point at. */
function areaAround(recs: BoardRecord[]): Box | undefined {
  const bs = recs.map((r) => r._b).filter((b): b is Box => !!b)
  if (!bs.length) return undefined
  const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y))
  const x1 = Math.max(...bs.map((b) => b.x + b.w)), y1 = Math.max(...bs.map((b) => b.y + b.h))
  const pad = Math.max(150, 0.3 * Math.max(x1 - x0, y1 - y0))
  const w = Math.max(x1 - x0 + 2 * pad, 700), h = Math.max(y1 - y0 + 2 * pad, 450)
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h }
}

// ---------------------------------------------------------------- turns

export interface Turn {
  n: number
  startedAt: string
  durationMs: number
  words: Word[]
  text: string
  hasImage: boolean
  /** The agent the user picked when the turn was recorded; none = the first agent that asks. */
  to?: string
  /** For a turn with no `to`: the agent that took it. */
  takenBy?: string
}

let turnCount = fs.readdirSync(TURNS).filter((f) => /^\d+\.json$/.test(f)).length
let waiters: (() => void)[] = []
/** Turns uploaded but not yet transcribed; they keep the order of turns. */
let processing: Promise<unknown> = Promise.resolve()

const turnPath = (n: number, ext: string) => path.join(TURNS, `${String(n).padStart(4, '0')}.${ext}`)

export function readTurn(n: number): Turn | undefined {
  const f = turnPath(n, 'json')
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : undefined
}

export function readTurnImage(n: number): string | undefined {
  const f = turnPath(n, 'png')
  return fs.existsSync(f) ? fs.readFileSync(f).toString('base64') : undefined
}

export const latestTurn = () => turnCount

export function addTurn(up: TurnUpload): number {
  const n = ++turnCount
  // The turn goes to the agent picked now, even if the user picks another one while it is transcribed.
  const to = activeAgent()?.name
  const ext = up.audioMime.includes('ogg') ? 'ogg' : 'webm'
  const audio = turnPath(n, ext)
  fs.writeFileSync(audio, Buffer.from(up.audioBase64, 'base64'))
  fs.writeFileSync(turnPath(n, 'ops.json'), JSON.stringify({ ops: up.ops, board: up.board, page: up.page }))

  // Short ids now, in the order things appeared, so the image badges match the text.
  for (const r of up.board) if (r.typeName === 'shape') ids.short(r.id)
  for (const op of up.ops) if ((op.after ?? op.before)?.typeName === 'shape') ids.short(op.id)

  // Freehand strokes are easier to read in a picture: ask the browser for the area around them now,
  // while the board still looks as it did at the end of the turn.
  const strokes = up.ops.map((o) => o.after).filter((r): r is BoardRecord => !!r && (r.type === 'draw' || r.type === 'highlight'))
  const area = areaAround(strokes)
  const labels = Object.fromEntries(up.board.filter((r) => r.typeName === 'shape').map((r) => [r.id, ids.short(r.id)]))
  const image = area
    ? boardImage({ bounds: area, labels }).then(
        (r) => r.png ?? undefined,
        (e) => (console.error('turn image failed', e), undefined),
      )
    : Promise.resolve(undefined)

  processing = processing.then(async () => {
    send({ type: 'status', text: `turn ${n}${to ? ` → ${to}` : ''}: transcribing…` })
    let words: Word[] = []
    let note = ''
    try {
      words = await transcribe(audio)
    } catch (e) {
      note = `\n(transcription failed: ${(e as Error).message.split('\n')[0]})`
    }
    const finalBoard = new Map(up.board.map((r) => [r.id, r]))
    const png = await image
    if (png) fs.writeFileSync(turnPath(n, 'png'), Buffer.from(png, 'base64'))
    const text = [
      `[turn ${n}, ${(up.durationMs / 1000).toFixed(1)}s, ${up.startedAt}${to ? `, for ${to}` : ''}]`,
      '',
      ...(up.page && up.page.all.length > 1 ? [`Page "${up.page.current.name}"`, ''] : []),
      'Timeline (speech in quotes; + added, ~ changed, - deleted, ☞ the pointer rested here, ⌁ laser pointer):',
      timeline(words, up.ops, finalBoard, ids, up.pointer ?? []) || '(nothing said or drawn)',
      '',
      'Net change in this turn:',
      netDiff(up.ops, finalBoard, ids),
      ...(up.view ? ['', viewText(up.view, finalBoard)] : []),
      png ? '\n(The turn has freehand strokes: an image of the area around them follows. Purple badges show short ids; a stroke\'s badge sits where the pen went down.)' : '',
    ].join('\n') + note
    const turn: Turn = { n, startedAt: up.startedAt, durationMs: up.durationMs, words, text, hasImage: !!png, to }
    fs.writeFileSync(turnPath(n, 'json'), JSON.stringify(turn, null, 1))
    const target = to ? getAgent(to) : undefined
    send({ type: 'status', text: to ? `turn ${n} ready for ${to}${target && !target.waiting ? ' (not listening now)' : ''}` : `turn ${n} ready (no agent picked)` })
    wakeWaiters()
  }).catch((e) => console.error('turn processing failed', e))
  return n
}

/** The newest wait_for_turn call of each agent: an older call still open is dead (the client gave up on it). */
const currentWait = new Map<string, object>()

/**
 * The next turn for this agent, waiting up to timeoutMs for one: a turn sent to it,
 * or a turn sent to nobody that no other agent took. Turns for other agents are skipped.
 * `after` is the last turn the agent received; a turn after it is sent again even if the
 * server already sent it once (that answer may have been lost).
 */
export async function nextTurn(agent: Agent, timeoutMs: number, signal?: AbortSignal, after?: number): Promise<Turn | 'superseded' | undefined> {
  const deadline = Date.now() + timeoutMs
  // A new call from the same agent ends its older one, so a turn never goes to a dead call.
  const me = {}
  currentWait.set(agent.name, me)
  wakeWaiters()
  let from = after ?? agent.cursor
  touch(agent, +1)
  try {
    while (true) {
      if (currentWait.get(agent.name) !== me) return 'superseded'
      for (let n = from + 1; n <= turnCount; n++) {
        const t = readTurn(n)
        if (!t) break // still being transcribed; turns are processed in order
        from = n
        setCursor(agent, n)
        const mine = t.to ? t.to === agent.name : !t.takenBy || t.takenBy === agent.name
        if (!mine) continue
        if (!t.to && !t.takenBy) fs.writeFileSync(turnPath(n, 'json'), JSON.stringify({ ...t, takenBy: agent.name }, null, 1))
        send({ type: 'status', text: `${agent.name} is reading turn ${t.n}` })
        return t
      }
      const left = deadline - Date.now()
      if (left <= 0 || signal?.aborted) return undefined
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, left)
        signal?.addEventListener('abort', done, { once: true })
        waiters.push(done)
        function done() {
          clearTimeout(timer)
          resolve()
        }
      })
    }
  } finally {
    if (currentWait.get(agent.name) === me) currentWait.delete(agent.name)
    touch(agent, -1)
  }
}

function wakeWaiters() {
  const w = waiters
  waiters = []
  w.forEach((f) => f())
}

export const browserConnected = () => !!browser
