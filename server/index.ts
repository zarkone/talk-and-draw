import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import express from 'express'
import { WebSocketServer } from 'ws'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { TurnUpload } from '../shared/protocol.ts'
import { buildMcpServer } from './mcp.ts'
import { addTurn, attachBrowser, DATA } from './state.ts'
import { transcriberInfo } from './transcribe.ts'

const PORT = Number(process.env.PORT ?? 7311)
const HOST = process.env.HOST ?? '127.0.0.1'
const app = express()

// The server has no auth: it trusts anyone who can reach it. Allow only local pages and
// local clients. A check of Host stops DNS rebinding; a check of Origin stops other sites
// in the user's browser (a WebSocket is not subject to CORS).
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/
const extraHosts = (process.env.ALLOWED_HOSTS ?? '').split(',').filter(Boolean)
function allowed(host: string | undefined, origin: string | undefined): boolean {
  const ok = (h: string) => LOCAL.test(h) || extraHosts.includes(h.replace(/:\d+$/, ''))
  if (!host || !ok(host)) return false
  if (!origin) return true
  try {
    return ok(new URL(origin).host)
  } catch {
    return false
  }
}
app.use((req, res, next) => {
  if (allowed(req.headers.host, req.headers.origin)) next()
  else res.status(403).send('forbidden: not a local request\n')
})

// MCP over streamable HTTP, stateless: a fresh server object per request.
app.post('/mcp', express.json({ limit: '10mb' }), async (req, res) => {
  const server = buildMcpServer()
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  res.on('close', () => {
    transport.close()
    server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
})
app.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').end())

app.post('/api/turn', express.json({ limit: '200mb' }), (req, res) => {
  const n = addTurn(req.body as TurnUpload)
  res.json({ n })
})

app.get('/api/health', (_req, res) => res.json({ ok: true, data: DATA, whisper: transcriberInfo() }))

const dist = path.resolve('dist')
if (fs.existsSync(dist)) app.use(express.static(dist))

const httpServer = http.createServer(app)
const wss = new WebSocketServer({
  server: httpServer,
  path: '/ws',
  verifyClient: ({ req }: { req: http.IncomingMessage }) => allowed(req.headers.host, req.headers.origin),
})
wss.on('connection', (ws) => attachBrowser(ws))

httpServer.listen(PORT, HOST, () => {
  const w = transcriberInfo()
  console.log(`talk-and-draw server on http://localhost:${PORT}  (MCP: /mcp, data: ${DATA})`)
  console.log(`whisper model: ${w.model}${w.modelExists ? '' : '  <-- MISSING'}  lang: ${w.lang}`)
})
