// Messages between the browser (tldraw) and the server.
// The browser is the source of truth for the board. The server keeps a mirror,
// owns the short-id map, and talks to Claude over MCP.

/** A tldraw shape or binding record, plus fields the browser computes. */
export interface BoardRecord {
  id: string
  typeName: 'shape' | 'binding'
  type: string
  x?: number
  y?: number
  rotation?: number
  parentId?: string
  fromId?: string // bindings
  toId?: string // bindings
  props: Record<string, any>
  /** Page bounds, computed by the editor. */
  _b?: { x: number; y: number; w: number; h: number }
  /** Plain text of richText / name, computed by the editor. */
  _text?: string
}

/** One user gesture on one record, after coalescing. */
export interface BoardOp {
  /** ms since the turn started (same clock as the audio). */
  t: number
  kind: 'add' | 'update' | 'remove'
  id: string
  before?: BoardRecord
  after?: BoardRecord
}

export interface TurnUpload {
  startedAt: string // ISO time
  durationMs: number
  audioBase64: string
  audioMime: string
  ops: BoardOp[]
  board: BoardRecord[]
  /** PNG of the board, sent when the turn has freehand strokes. */
  imageBase64?: string
}

/** A shape Claude asks to create. Ids are short ids (s12) or refs within one call. */
export interface ShapeSpec {
  ref?: string
  type: 'geo' | 'text' | 'note' | 'arrow' | 'frame'
  geo?: string
  x?: number
  y?: number
  w?: number
  h?: number
  text?: string
  color?: string
  fill?: string
  dash?: string
  size?: string
  from?: string | { x: number; y: number }
  to?: string | { x: number; y: number }
}

/** What the server sends the browser to apply. Ids here are tldraw ids. */
export type ApplyOp =
  | { op: 'create'; id: string; spec: ShapeSpec & { from?: string | { x: number; y: number }; to?: string | { x: number; y: number } } }
  | { op: 'update'; id: string; patch: Partial<Pick<ShapeSpec, 'x' | 'y' | 'w' | 'h' | 'text' | 'color' | 'fill' | 'geo' | 'dash' | 'size'>> }
  | { op: 'delete'; id: string }

export type ServerToBrowser =
  | { type: 'rpc'; id: number; method: 'apply'; params: { ops: ApplyOp[] } }
  | { type: 'rpc'; id: number; method: 'image'; params: { ids?: string[] } }
  | { type: 'say'; text: string }
  | { type: 'status'; text: string }

export type BrowserToServer =
  | { type: 'board'; records: BoardRecord[] }
  | { type: 'rpc-result'; id: number; result?: any; error?: string }
