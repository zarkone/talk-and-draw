import { useEffect, useState, useSyncExternalStore } from 'react'
import { Tldraw, useEditor, type TLComponents, type TLUiOverrides } from 'tldraw'
import { GeoWithKinds, ToolbarWithKinds, kindAssetUrls, kindTranslations } from './kinds.tsx'
import { attachEditor, detachAgent, dismiss, getState, selectAgent, subscribe, toggleRecording } from './session.ts'

const useSession = () => useSyncExternalStore(subscribe, getState)

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [])
  const s = Math.floor((now - since) / 1000)
  return <span>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>
}

/** A Space press shorter than this, with no mouse press during it, is a tap. */
const TAP_MS = 300

/**
 * Push to talk, push again to send. Shortcut: tap Space.
 * Holding Space still pans the canvas (tldraw's default), so only a short tap
 * with no mouse press in between toggles recording.
 */
function TalkPanel() {
  const editor = useEditor()
  const s = useSession()

  useEffect(() => {
    let downAt = 0
    let pressedPointer = false
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      return !!editor.getEditingShapeId() || !!t?.closest('input, textarea, [contenteditable="true"]')
    }
    const onDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || typing(e)) return
      downAt = performance.now()
      pressedPointer = false
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !downAt) return
      const tap = performance.now() - downAt < TAP_MS && !pressedPointer
      downAt = 0
      if (tap && !typing(e)) toggleRecording()
    }
    const onPointer = () => {
      if (downAt) pressedPointer = true
    }
    window.addEventListener('keydown', onDown, { capture: true })
    window.addEventListener('keyup', onUp, { capture: true })
    window.addEventListener('pointerdown', onPointer, { capture: true })
    return () => {
      window.removeEventListener('keydown', onDown, { capture: true })
      window.removeEventListener('keyup', onUp, { capture: true })
      window.removeEventListener('pointerdown', onPointer, { capture: true })
    }
  }, [editor])

  return (
    <div className="talk-panel">
      <span className={`dot ${s.connected ? 'on' : 'off'}`} title={s.connected ? 'server connected' : 'server not connected'} />
      <button className={`talk ${s.recording ? 'rec' : ''}`} onClick={() => toggleRecording()}
        // Keep focus off the button, or Space would also "click" it and toggle twice.
        onMouseDown={(e) => e.preventDefault()}
        title="Start / send a turn (tap Space)"
      >
        {s.recording ? <>■ Send <Elapsed since={s.recordStart} /></> : '● Talk'}
      </button>
      <AgentPicker />
      {s.status && !s.recording && <span className="status">{s.status}</span>}
    </div>
  )
}

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000)
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`
}

/** Which Claude session gets the turns: the picked one shows next to Talk; click it for the list. */
function AgentPicker() {
  const s = useSession()
  const [open, setOpen] = useState(false)
  const active = s.agents.find((a) => a.name === s.activeAgent)
  return (
    <div className="agent-picker">
      <button className={`agent-current ${active ? '' : 'none'}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}
        title="The agent that gets your turns. Click to pick another one.">
        → {active ? <><span className={`dot ${active.waiting ? 'on' : active.online ? 'idle' : 'off'}`} /> {active.name}</> : 'no agent'} ▾
      </button>
      {open && (
        <div className="agent-list" onMouseDown={(e) => e.preventDefault()}>
          {!s.agents.length && <div className="agent-empty">No agent attached. In Claude Code, say "listen to the board".</div>}
          {s.agents.map((a) => (
            <label key={a.name} className={`agent-row ${a.online ? '' : 'offline'}`}>
              <input type="radio" name="agent" checked={a.name === s.activeAgent} onChange={() => { selectAgent(a.name); setOpen(false) }} />
              <span className={`dot ${a.waiting ? 'on' : a.online ? 'idle' : 'off'}`}
                title={a.waiting ? 'listening now' : a.online ? 'busy (working on a turn)' : `last seen ${ago(a.lastSeen)}`} />
              <span className="agent-text">
                <b>{a.name}</b>
                {(a.project || a.branch) && <span className="agent-where">{a.project}{a.branch ? ` @ ${a.branch}` : ''}</span>}
                {a.about && <span className="agent-about">{a.about}</span>}
                {!a.online && <span className="agent-about">last seen {ago(a.lastSeen)}</span>}
              </span>
              <button className="agent-x" title="Remove from the list" onClick={(e) => { e.preventDefault(); detachAgent(a.name) }}>×</button>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function ClaudePanel() {
  const s = useSession()
  if (!s.messages.length && !s.caption) return null
  return (
    <div className="claude-panel">
      {s.caption && <div className="msg caption"><b>Flow</b> {s.caption}</div>}
      {s.messages.map((m) => (
        <div key={m.id} className="msg" onClick={() => dismiss(m.id)} title="click to dismiss">
          <b>{m.from ?? 'Claude'}</b> {m.text}
        </div>
      ))}
    </div>
  )
}

const components: TLComponents = { TopPanel: TalkPanel, SharePanel: ClaudePanel, Toolbar: ToolbarWithKinds }
const shapeUtils = [GeoWithKinds]

/**
 * [ zooms out and ] zooms in. tldraw uses these keys for "send to back" and
 * "bring to front"; those two keep their menu entries but lose the shortcut.
 */
const overrides: TLUiOverrides = {
  translations: kindTranslations,
  actions(_editor, actions) {
    const a = { ...actions }
    a['zoom-in'] = { ...a['zoom-in'], kbd: `${a['zoom-in'].kbd},]` }
    a['zoom-out'] = { ...a['zoom-out'], kbd: `${a['zoom-out'].kbd},[` }
    a['bring-to-front'] = { ...a['bring-to-front'], kbd: undefined }
    a['send-to-back'] = { ...a['send-to-back'], kbd: undefined }
    return a
  },
}

export function App() {
  return (
    <div style={{ position: 'fixed', inset: 0 }}>
      <Tldraw persistenceKey="talk-and-draw" shapeUtils={shapeUtils} assetUrls={kindAssetUrls} components={components} overrides={overrides} onMount={(editor) => {
        ;(window as any).editor = editor // handy for debugging in the console
        return attachEditor(editor)
      }} />
    </div>
  )
}
