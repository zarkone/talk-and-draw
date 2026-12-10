import { useEffect, useState, useSyncExternalStore } from 'react'
import { Tldraw, useEditor, type TLComponents, type TLUiOverrides } from 'tldraw'
import { GeoWithKinds, ToolbarWithKinds, kindAssetUrls, kindTranslations } from './kinds.tsx'
import { attachEditor, dismiss, getState, subscribe, toggleRecording } from './session.ts'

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
      {s.status && !s.recording && <span className="status">{s.status}</span>}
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
          <b>Claude</b> {m.text}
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
