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
  /** Freehand strokes: the path in page coordinates, simplified. */
  _pts?: [number, number][]
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface PageInfo {
  current: { id: string; name: string }
  all: { id: string; name: string }[]
}

/** One user gesture on one record, after coalescing. */
export interface BoardOp {
  /** ms since the turn started (same clock as the audio). */
  t: number
  /** ms since the turn started, when the gesture ended. */
  tEnd?: number
  kind: 'add' | 'update' | 'remove'
  id: string
  before?: BoardRecord
  after?: BoardRecord
}

/** A Claude session attached to the board, as the board lists it. */
export interface AgentInfo {
  name: string
  project?: string
  branch?: string
  about?: string
  online: boolean
  /** It is in wait_for_turn now: a turn reaches it at once. */
  waiting: boolean
  lastSeen: number
}

/** The page area the user sees. */
export interface View extends Box {
  zoom: number
}

/**
 * What the pointer did while recording, without drawing:
 * a dwell (the pointer rested on a spot), or a laser trail (tldraw's laser tool, which leaves no shape).
 */
export type PointerEvent =
  | { kind: 'dwell'; t: number; x: number; y: number; target?: string }
  | { kind: 'laser'; t: number; tEnd: number; pts: [number, number][] }

export interface TurnUpload {
  startedAt: string // ISO time
  durationMs: number
  audioBase64: string
  audioMime: string
  ops: BoardOp[]
  board: BoardRecord[]
  page?: PageInfo
  pointer?: PointerEvent[]
  /** The view at the end of the turn. */
  view?: View
}

/** A shape Claude asks to create. Ids are short ids (s12) or refs within one call. */
export interface ShapeSpec {
  ref?: string
  type: 'geo' | 'text' | 'note' | 'arrow' | 'frame' | 'line' | 'stroke' | 'badge'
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
  /** Arrows. */
  from_side?: Side
  to_side?: Side
  bend?: number
  start_head?: string
  end_head?: string
  kind?: 'arc' | 'elbow'
  label_pos?: number
  /** Badges: the shape (tldraw id) to put the badge on, and where along an arrow (0–1). */
  on?: string
  t?: number
  /** geo / text font, and the color of a geo label. */
  font?: 'draw' | 'sans' | 'serif' | 'mono'
  label_color?: string
  /** Label placement in a geo shape. */
  align?: 'start' | 'middle' | 'end'
  valign?: 'start' | 'middle' | 'end'
  /** Lines: page points; smooth = a cubic spline through them. */
  points?: { x: number; y: number }[]
  smooth?: boolean
  /** Strokes (pen marks): closed loop; highlighter pen in place of the normal pen. */
  closed?: boolean
  highlight?: boolean
}

export type Side = 'top' | 'bottom' | 'left' | 'right' | 'center'

/** Geo outlines this app adds to tldraw, for system-design diagrams (see src/kinds.tsx). */
export const CUSTOM_GEOS = ['database', 'queue', 'cache', 'storage', 'client', 'user', 'stack', 'final'] as const
export type CustomGeo = (typeof CUSTOM_GEOS)[number]

export type ShapePatch = Partial<Pick<ShapeSpec, 'x' | 'y' | 'w' | 'h' | 'text' | 'color' | 'fill' | 'geo' | 'dash' | 'size' | 'bend' | 'start_head' | 'end_head' | 'kind' | 'label_pos'>>

/** What the server sends the browser to apply. Ids here are tldraw ids. */
export type ApplyOp =
  | { op: 'create'; id: string; spec: ShapeSpec & { from?: string | { x: number; y: number }; to?: string | { x: number; y: number } } }
  | { op: 'update'; id: string; patch: ShapePatch }
  | { op: 'delete'; id: string }

export type ServerToBrowser =
  | { type: 'rpc'; id: number; method: 'apply'; params: { ops: ApplyOp[] } }
  | { type: 'rpc'; id: number; method: 'image'; params: ImageParams }
  | { type: 'rpc'; id: number; method: 'page'; params: { create?: string; go?: string } }
  | { type: 'rpc'; id: number; method: 'camera'; params: { ids?: string[] } }
  | { type: 'rpc'; id: number; method: 'play'; params: { steps: { ids: string[]; say: string }[]; stepMs: number } }
  | { type: 'say'; text: string; from?: string }
  | { type: 'agents'; agents: AgentInfo[]; active?: string }
  | { type: 'status'; text: string }

export type BrowserToServer =
  | { type: 'board'; records: BoardRecord[]; page: PageInfo }
  | { type: 'view'; view: View }
  | { type: 'select-agent'; name: string }
  | { type: 'detach-agent'; name: string }
  | { type: 'rpc-result'; id: number; result?: any; error?: string }

export interface ImageParams {
  /** tldraw ids to include; default: every shape on the page (or in `bounds`). */
  ids?: string[]
  /** Crop to this page area. */
  bounds?: Box
  /** tldraw id -> short id: drawn as small badges on the image. */
  labels?: Record<string, string>
}
