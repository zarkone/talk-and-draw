import { createRoot } from 'react-dom/client'
import 'tldraw/tldraw.css'
import './style.css'
import { App } from './App.tsx'

createRoot(document.getElementById('root')!).render(<App />)
