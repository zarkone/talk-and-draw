import type { Editor, TLRecord } from 'tldraw'
import type { AgentInfo, BoardOp, BoardRecord, BrowserToServer, PointerEvent, ServerToBrowser, TurnUpload, View } from '../shared/protocol.ts'
import { playFlow } from './flow.ts'
import { applyOps, cached, exportPng, pageInfo, pageOp, serialize, serializeBoard, zoomTo } from './board.ts'

/** Two events on one record closer than this are one gesture. */
const GESTURE_GAP_MS = 800

export interface SessionState {
  connected: boolean
  recording: boolean
  recordStart: number
  status: string
  messages: { id: number; text: string; from?: string }[]
  /** Claude sessions attached to the board, and the one that gets the turns. */
  agents: AgentInfo[]
  activeAgent?: string
  /** The current step of play_flow. */
  caption?: string
}

let state: SessionState = { connected: false, recording: false, recordStart: 0, status: '', messages: [], agents: [] }
const subs = new Set<() => void>()
const set = (p: Partial<SessionState>) => {
  state = { ...state, ...p }
  subs.forEach((f) => f())
}
export const getState = () => state
export const subscribe = (f: () => void) => {
  subs.add(f)
  return () => subs.delete(f)
}
let msgSeq = 0
export const dismiss = (id: number) => set({ messages: state.messages.filter((m) => m.id !== id) })

let editor: Editor | undefined

// ---------------------------------------------------------------- server link

let ws: WebSocket | undefined
const wsSend = (m: BrowserToServer) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m))
const sendBoard = (e: Editor) => wsSend({ type: 'board', records: serializeBoard(e), page: pageInfo(e) })

function viewOf(e: Editor): View {
  const b = e.getViewportPageBounds()
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h), zoom: Math.round(e.getZoomLevel() * 100) / 100 }
}

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
  ws.onopen = () => {
    set({ connected: true })
    if (editor) {
      sendBoard(editor)
      wsSend({ type: 'view', view: viewOf(editor) })
    }
  }
  ws.onclose = () => {
    set({ connected: false })
    setTimeout(connect, 1000)
  }
  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data) as ServerToBrowser
    if (msg.type === 'status') set({ status: msg.text })
    else if (msg.type === 'say') set({ messages: [...state.messages, { id: ++msgSeq, text: msg.text, from: msg.from }].slice(-4) })
    else if (msg.type === 'agents') set({ agents: msg.agents, activeAgent: msg.active })
    else if (msg.type === 'rpc') {
      try {
        if (!editor) throw new Error('editor not ready')
        let result: unknown
        if (msg.method === 'apply') {
          applyOps(editor, msg.params.ops)
          result = { ok: true, board: serializeBoard(editor), page: pageInfo(editor) }
        } else if (msg.method === 'page') {
          pageOp(editor, msg.params)
          result = { board: serializeBoard(editor), page: pageInfo(editor) }
        } else if (msg.method === 'camera') {
          zoomTo(editor, msg.params.ids)
          result = { ok: true }
        } else if (msg.method === 'play') {
          await playFlow(editor, msg.params.steps, msg.params.stepMs, (caption) => set({ caption }))
          result = { ok: true }
        } else {
          result = { png: await exportPng(editor, msg.params) }
        }
        wsSend({ type: 'rpc-result', id: msg.id, result })
      } catch (e) {
        wsSend({ type: 'rpc-result', id: msg.id, error: (e as Error).message })
      }
    }
  }
}

// ---------------------------------------------------------------- editor hookup

export function attachEditor(e: Editor) {
  editor = e
  if (!ws) connect()
  else sendBoard(e)

  // Keep the server's mirror fresh: any document change, from anyone, and page switches.
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = () => {
    clearTimeout(timer)
    timer = setTimeout(() => sendBoard(e), 300)
  }
  const unMirror = e.store.listen(refresh, { scope: 'document' })
  let pageId = e.getCurrentPageId()
  let viewTimer: ReturnType<typeof setTimeout> | undefined
  let lastView = ''
  const unPage = e.store.listen(() => {
    if (e.getCurrentPageId() !== pageId) {
      pageId = e.getCurrentPageId()
      refresh()
    }
    // The camera moved: tell the server what the user sees, at most every 300 ms.
    if (!viewTimer) {
      viewTimer = setTimeout(() => {
        viewTimer = undefined
        const v = viewOf(e)
        const key = JSON.stringify(v)
        if (key !== lastView) {
          lastView = key
          wsSend({ type: 'view', view: v })
        }
      }, 300)
    }
  }, { scope: 'session' })

  // User gestures, only while recording. Claude's edits come in as "remote" and are skipped.
  const unOps = e.store.listen(({ changes }) => {
    if (!rec) return
    const t = performance.now() - rec.t0
    const relevant = (r: TLRecord) => r.typeName === 'shape' || r.typeName === 'binding'
    for (const r of Object.values(changes.added)) if (relevant(r)) push(t, 'add', r.id, undefined, serialize(e, r))
    for (const [from, to] of Object.values(changes.updated)) {
      if (!relevant(to)) continue
      const before = cached(from.id) ?? serialize(e, from)
      push(t, 'update', to.id, before, serialize(e, to))
    }
    for (const r of Object.values(changes.removed)) if (relevant(r)) push(t, 'remove', r.id, cached(r.id) ?? serialize(e, r), undefined)
  }, { scope: 'document', source: 'user' })

  // Prime the cache so the first update of each shape has a "before" with bounds.
  serializeBoard(e)
  return () => {
    unMirror()
    unPage()
    unOps()
  }
}

// ---------------------------------------------------------------- recording

interface Recording {
  t0: number
  startedAt: string
  recorder: MediaRecorder
  stream: MediaStream
  chunks: Blob[]
  ops: (BoardOp & { lastT: number })[]
  pointer: PointerEvent[]
  sampler?: ReturnType<typeof setInterval>
}

/** The pointer must rest this long (ms) within DWELL_PX screen pixels to count as pointing. */
const DWELL_MS = 400
const DWELL_PX = 10

/**
 * Sample the pointer while recording. A rest becomes a "dwell" on the shape under it;
 * a drag with the laser tool becomes a "laser" trail. Drawing and dragging are left
 * out: the board changes already show them.
 */
function startPointerSampler(e: Editor, r: Recording) {
  let anchor: { x: number; y: number } | undefined
  let since = 0
  let emitted = false
  let lastKey = ''
  let laser: { t: number; pts: [number, number][] } | undefined
  r.sampler = setInterval(() => {
    const t = performance.now() - r.t0
    const p = e.inputs.getCurrentPagePoint()
    const zoom = e.getZoomLevel()
    const down = e.inputs.getIsPointing()
    if (e.getCurrentToolId() === 'laser') {
      anchor = undefined
      if (down) {
        laser ??= { t, pts: [] }
        const last = laser.pts[laser.pts.length - 1]
        if (!last || Math.hypot(p.x - last[0], p.y - last[1]) > 3 / zoom) laser.pts.push([Math.round(p.x), Math.round(p.y)])
      } else if (laser) {
        if (laser.pts.length >= 2) r.pointer.push({ kind: 'laser', t: laser.t, tEnd: t, pts: laser.pts })
        laser = undefined
        lastKey = ''
      }
      return
    }
    if (down) {
      anchor = undefined
      lastKey = ''
      return
    }
    if (!anchor || Math.hypot(p.x - anchor.x, p.y - anchor.y) > DWELL_PX / zoom) {
      anchor = { x: p.x, y: p.y }
      since = t
      emitted = false
      return
    }
    if (emitted || t - since < DWELL_MS) return
    emitted = true
    const shape = e.getShapeAtPoint(p, { hitInside: true, margin: 8 / zoom, renderingOnly: true })
    // One event per place: resting twice on the same shape (or the same empty spot) is one pointing.
    const key = shape?.id ?? `${Math.round(p.x / 60)},${Math.round(p.y / 60)}`
    if (key === lastKey) return
    lastKey = key
    r.pointer.push({ kind: 'dwell', t: since, x: Math.round(p.x), y: Math.round(p.y), target: shape?.id })
  }, 100)
}
let rec: Recording | undefined

/** Merge an event into the open gesture on the same record, or start a new one. */
function push(t: number, kind: BoardOp['kind'], id: string, before?: BoardRecord, after?: BoardRecord) {
  if (!rec) return
  let open: (typeof rec.ops)[number] | undefined
  for (let i = rec.ops.length - 1; i >= 0; i--) {
    if (rec.ops[i].id === id) {
      open = rec.ops[i]
      break
    }
  }
  if (open && t - open.lastT < GESTURE_GAP_MS) {
    open.lastT = t
    if (kind === 'remove') {
      if (open.kind === 'add') rec.ops.splice(rec.ops.indexOf(open), 1) // drawn and erased: nothing happened
      else {
        open.kind = 'remove'
        open.after = undefined
      }
    } else {
      if (open.kind === 'remove') open.kind = 'update'
      open.after = after
    }
    return
  }
  rec.ops.push({ t, lastT: t, kind, id, before, after })
}

export async function startRecording() {
  if (rec || state.recording) return
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
  const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m))
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
  const r: Recording = { t0: 0, startedAt: '', recorder, stream, chunks: [], ops: [], pointer: [] }
  recorder.ondataavailable = (ev) => ev.data.size && r.chunks.push(ev.data)
  await new Promise<void>((resolve) => {
    recorder.onstart = () => {
      // The audio timeline and the op timeline share this zero.
      r.t0 = performance.now()
      r.startedAt = new Date().toISOString()
      resolve()
    }
    recorder.start()
  })
  rec = r
  if (editor) startPointerSampler(editor, r)
  set({ recording: true, recordStart: Date.now(), status: 'recording' })
}

export async function stopRecording() {
  const r = rec
  if (!r || !editor) return
  rec = undefined
  clearInterval(r.sampler)
  const durationMs = performance.now() - r.t0
  const stopped = new Promise<void>((resolve) => (r.recorder.onstop = () => resolve()))
  r.recorder.stop()
  await stopped
  r.stream.getTracks().forEach((t) => t.stop())
  set({ recording: false, status: 'uploading…' })

  const blob = new Blob(r.chunks, { type: r.recorder.mimeType })
  const audioBase64 = await blobToBase64(blob)
  const ops: BoardOp[] = r.ops.map(({ lastT, ...op }) => ({ ...op, tEnd: lastT }))
  // The server asks for an image of the strokes afterwards: it knows the short ids for the badges.
  const upload: TurnUpload = {
    startedAt: r.startedAt,
    durationMs,
    audioBase64,
    audioMime: r.recorder.mimeType,
    ops,
    board: serializeBoard(editor),
    page: pageInfo(editor),
    // The pointer rests before the Space tap that ends the turn: that last dwell is not pointing.
    pointer: r.pointer.filter((p) => p.kind === 'laser' || p.t < durationMs - DWELL_MS - 200),
    view: viewOf(editor),
  }
  try {
    const res = await fetch('/api/turn', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(upload) })
    const { n } = await res.json()
    set({ status: `turn ${n} sent` })
  } catch (e) {
    set({ status: `upload failed: ${(e as Error).message}` })
  }
}

/** Send the user's turns to this agent from now on. */
export const selectAgent = (name: string) => {
  set({ activeAgent: name })
  wsSend({ type: 'select-agent', name })
}
export const detachAgent = (name: string) => wsSend({ type: 'detach-agent', name })

export const toggleRecording = () => (state.recording ? stopRecording() : startRecording().catch((e) => set({ status: `mic: ${e.message}` })))

async function blobToBase64(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}
