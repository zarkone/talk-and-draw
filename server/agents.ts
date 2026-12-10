// Claude sessions attached to the board. Each one attaches with a name and some
// context (project, branch, a line about what it does). The user picks one in
// the board; each turn goes to the agent that was picked when it was recorded.

import fs from 'node:fs'
import path from 'node:path'
import type { AgentInfo } from '../shared/protocol.ts'

export interface Agent {
  name: string
  project?: string
  branch?: string
  about?: string
  attachedAt: number
  lastSeen: number
  /** The last turn this agent has looked at: it gets only later turns. */
  cursor: number
  /** wait_for_turn calls in progress. */
  waiting: number
}

/** An agent counts as online while it waits for a turn, or for this long after its last call. */
const ONLINE_MS = 3 * 60 * 1000
/** Agents not seen for this long drop off the list. */
const FORGET_MS = 24 * 60 * 60 * 1000

let file = ''
const agents = new Map<string, Agent>()
let active: string | undefined
let listener: () => void = () => {}

export function loadAgents(dataDir: string) {
  file = path.join(dataDir, 'agents.json')
  if (!fs.existsSync(file)) return
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { agents: Agent[]; active?: string }
  for (const a of saved.agents) if (Date.now() - a.lastSeen < FORGET_MS) agents.set(a.name, { ...a, waiting: 0 })
  active = saved.active && agents.has(saved.active) ? saved.active : undefined
}

function save() {
  fs.writeFileSync(file, JSON.stringify({ agents: [...agents.values()], active }, null, 1))
}

function changed() {
  save()
  listener()
}

/** Called on every change, to tell the browser. */
export const onAgentsChange = (f: () => void) => (listener = f)

const online = (a: Agent) => a.waiting > 0 || Date.now() - a.lastSeen < ONLINE_MS

/** Attach (or update) an agent. A new agent starts after the latest turn: it does not get old turns. */
export function attach(info: { name: string; project?: string; branch?: string; about?: string }, latestTurn: number): Agent {
  const now = Date.now()
  const old = agents.get(info.name)
  const a: Agent = old
    ? { ...old, ...strip(info), lastSeen: now }
    : { ...strip(info), name: info.name, attachedAt: now, lastSeen: now, cursor: latestTurn, waiting: 0 }
  agents.set(a.name, a)
  // The first agent to attach is picked; the user can pick another in the board.
  if (!active || !agents.has(active)) active = a.name
  changed()
  return a
}

const strip = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')) as T

export function detach(name: string): boolean {
  if (!agents.delete(name)) return false
  if (active === name) {
    // Pick the agent seen most recently, if any is online.
    const next = [...agents.values()].filter(online).sort((x, y) => y.lastSeen - x.lastSeen)[0]
    active = next?.name
  }
  changed()
  return true
}

export function select(name: string) {
  if (!agents.has(name)) return
  active = name
  changed()
}

export const getAgent = (name: string) => agents.get(name)
export const activeAgent = () => (active ? agents.get(active) : undefined)

export function touch(a: Agent, waitingDelta = 0) {
  a.lastSeen = Date.now()
  a.waiting = Math.max(0, a.waiting + waitingDelta)
  changed()
}

export function setCursor(a: Agent, n: number) {
  if (n > a.cursor) {
    a.cursor = n
    save()
  }
}

/** The list the board shows, picked agent first, then online ones, then by name. */
export function agentList(): { agents: AgentInfo[]; active?: string } {
  const list = [...agents.values()]
    .map((a) => ({ name: a.name, project: a.project, branch: a.branch, about: a.about, online: online(a), waiting: a.waiting > 0, lastSeen: a.lastSeen }))
    .sort((x, y) => Number(y.name === active) - Number(x.name === active) || Number(y.online) - Number(x.online) || x.name.localeCompare(y.name))
  return { agents: list, active }
}
