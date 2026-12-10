import type { Editor, TLRecord } from 'tldraw'
import type { BoardOp, BoardRecord, BrowserToServer, ServerToBrowser, TurnUpload } from '../shared/protocol.ts'
import { applyOps, cached, exportPng, pageInfo, pageOp, serialize, serializeBoard, zoomTo } from './board.ts'

/** Two events on one record closer than this are one gesture. */
const GESTURE_GAP_MS = 800

export interface SessionState {
  connected: boolean
  recording: boolean
  recordStart: number
  status: string
  messages: { id: number; text: string }[]
}

let state: SessionState = { connected: false, recording: false, recordStart: 0, status: '', messages: [] }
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

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
  ws.onopen = () => {
    set({ connected: true })
    if (editor) sendBoard(editor)
  }
  ws.onclose = () => {
    set({ connected: false })
    setTimeout(connect, 1000)
  }
  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data) as ServerToBrowser
    if (msg.type === 'status') set({ status: msg.text })
    else if (msg.type === 'say') set({ messages: [...state.messages, { id: ++msgSeq, text: msg.text }].slice(-4) })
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
  const unPage = e.store.listen(() => {
    if (e.getCurrentPageId() !== pageId) {
      pageId = e.getCurrentPageId()
      refresh()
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
  const r: Recording = { t0: 0, startedAt: '', recorder, stream, chunks: [], ops: [] }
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
  set({ recording: true, recordStart: Date.now(), status: 'recording' })
}

export async function stopRecording() {
  const r = rec
  if (!r || !editor) return
  rec = undefined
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
  }
  try {
    const res = await fetch('/api/turn', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(upload) })
    const { n } = await res.json()
    set({ status: `turn ${n} sent` })
  } catch (e) {
    set({ status: `upload failed: ${(e as Error).message}` })
  }
}

export const toggleRecording = () => (state.recording ? stopRecording() : startRecording().catch((e) => set({ status: `mic: ${e.message}` })))

async function blobToBase64(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}
