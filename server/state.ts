import fs from 'node:fs'
import path from 'node:path'
import type { WebSocket } from 'ws'
import type { ApplyOp, BoardRecord, BrowserToServer, ServerToBrowser, TurnUpload } from '../shared/protocol.ts'
import { describeBoard, netDiff, timeline, type Word } from './describe.ts'
import { IdMap } from './ids.ts'
import { transcribe } from './transcribe.ts'

export const DATA = path.resolve(process.env.DATA_DIR ?? 'data')
const TURNS = path.join(DATA, 'turns')
fs.mkdirSync(TURNS, { recursive: true })

export const ids = new IdMap(path.join(DATA, 'ids.json'))

// ---------------------------------------------------------------- board mirror

const BOARD_FILE = path.join(DATA, 'board.json')
export let board = new Map<string, BoardRecord>()
let boardSaveTimer: NodeJS.Timeout | undefined // declared before the first setBoard call below
if (fs.existsSync(BOARD_FILE)) setBoard(JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8')))

function setBoard(records: BoardRecord[]) {
  board = new Map(records.map((r) => [r.id, r]))
  for (const r of records) if (r.typeName === 'shape') ids.short(r.id) // stable ids in creation order
  clearTimeout(boardSaveTimer)
  boardSaveTimer = setTimeout(() => fs.writeFileSync(BOARD_FILE, JSON.stringify(records)), 500)
}

export const boardText = () => describeBoard(board, ids)

// ---------------------------------------------------------------- browser link

let browser: WebSocket | undefined
let rpcSeq = 0
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()

export function attachBrowser(ws: WebSocket) {
  browser?.close()
  browser = ws
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as BrowserToServer
    if (msg.type === 'board') setBoard(msg.records)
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

function rpc<T>(method: 'apply' | 'image', params: any, timeoutMs = 15000): Promise<T> {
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

export const applyOps = (ops: ApplyOp[]) => rpc<{ ok: true; board: BoardRecord[] }>('apply', { ops }).then((r) => {
  setBoard(r.board)
  return r
})

/** PNG (base64) of the board, or of some shapes (tldraw ids). */
export const boardImage = (longIds?: string[]) => rpc<{ png: string | null }>('image', { ids: longIds }, 30000)

// ---------------------------------------------------------------- turns

export interface Turn {
  n: number
  startedAt: string
  durationMs: number
  words: Word[]
  text: string
  hasImage: boolean
}

let turnCount = fs.readdirSync(TURNS).filter((f) => /^\d+\.json$/.test(f)).length
const STATE_FILE = path.join(DATA, 'state.json')
let lastDelivered: number = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).lastDelivered : turnCount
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
  const ext = up.audioMime.includes('ogg') ? 'ogg' : 'webm'
  const audio = turnPath(n, ext)
  fs.writeFileSync(audio, Buffer.from(up.audioBase64, 'base64'))
  if (up.imageBase64) fs.writeFileSync(turnPath(n, 'png'), Buffer.from(up.imageBase64, 'base64'))
  fs.writeFileSync(turnPath(n, 'ops.json'), JSON.stringify({ ops: up.ops, board: up.board }))

  processing = processing.then(async () => {
    send({ type: 'status', text: `turn ${n}: transcribing…` })
    let words: Word[] = []
    let note = ''
    try {
      words = await transcribe(audio)
    } catch (e) {
      note = `\n(transcription failed: ${(e as Error).message.split('\n')[0]})`
    }
    const finalBoard = new Map(up.board.map((r) => [r.id, r]))
    for (const r of up.board) if (r.typeName === 'shape') ids.short(r.id)
    for (const op of up.ops) if ((op.after ?? op.before)?.typeName === 'shape') ids.short(op.id)
    const text = [
      `[turn ${n}, ${(up.durationMs / 1000).toFixed(1)}s, ${up.startedAt}]`,
      '',
      'Timeline (speech in quotes; + added, ~ changed, - deleted):',
      timeline(words, up.ops, finalBoard, ids) || '(nothing said or drawn)',
      '',
      'Net change in this turn:',
      netDiff(up.ops, finalBoard, ids),
      up.imageBase64 ? '\n(The turn has freehand strokes: an image of the board follows.)' : '',
    ].join('\n') + note
    const turn: Turn = { n, startedAt: up.startedAt, durationMs: up.durationMs, words, text, hasImage: !!up.imageBase64 }
    fs.writeFileSync(turnPath(n, 'json'), JSON.stringify(turn, null, 1))
    send({ type: 'status', text: `turn ${n} ready for Claude` })
    const w = waiters
    waiters = []
    w.forEach((f) => f())
  }).catch((e) => console.error('turn processing failed', e))
  return n
}

/** Next turn Claude has not seen yet, waiting up to timeoutMs for one. */
export async function nextTurn(timeoutMs: number, signal?: AbortSignal): Promise<Turn | undefined> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    const t = readTurn(lastDelivered + 1)
    if (t) {
      lastDelivered = t.n
      fs.writeFileSync(STATE_FILE, JSON.stringify({ lastDelivered }))
      send({ type: 'status', text: `Claude is reading turn ${t.n}` })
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
}

export const browserConnected = () => !!browser
