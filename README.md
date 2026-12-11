# talk-and-draw

Tldraw whiteboard + your pencil and tablet. Mixes voice and draw events. Agent
skill to listen and draw back.

> [!WARNING]
> Proof of concept, but works for me.

![The whiteboard on the left, a Claude Code session on the right](docs/screenshot.png)

A tldraw whiteboard with a push-to-talk button. Each recording is a "turn":
your speech (transcribed locally by whisper.cpp, with word timestamps) and your
board changes, merged into one timeline. Claude reads the turns and draws back
through an MCP server.

## Requirements

- Node.js 24 or later (the server runs TypeScript directly)
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`whisper-cli` on `PATH`) and `ffmpeg`
- a whisper model, for example:

  ```sh
  mkdir -p ~/.cache/whisper-cpp
  curl -L -o ~/.cache/whisper-cpp/ggml-large-v3-turbo.bin \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin
  ```

With Nix, `nix develop` gives Node, whisper.cpp and ffmpeg (the model is still a
separate download). Without Nix, drop the `nix develop -c` prefix below.

## Run

```sh
nix develop -c npm install      # once
nix develop -c npm run dev      # server on :7311, web on :5151
```

Open http://localhost:5151. Press **● Talk** (or tap <kbd>Space</kbd>; holding Space still pans), talk and
draw, then press **■ Send**. In Claude Code, in this folder, say "listen to the
board". The project `.mcp.json` registers the server; approve it once.

Single port: `npm run build && nix develop -c npm start`, then open http://localhost:7311.

Environment variables: `PORT` (7311), `HOST` (127.0.0.1), `DATA_DIR` (./data),
`WHISPER_MODEL` (~/.cache/whisper-cpp/ggml-large-v3-turbo.bin), `WHISPER_BIN`
(whisper-cli), `WHISPER_LANG` (auto; set `en`, `ru`, … if short clips get the
wrong language), `ALLOWED_HOSTS` (extra host names to accept, comma-separated).

## Security

The server has no authentication. Anyone who can reach it can read the board,
the transcripts and the recordings in `data/`, and can draw on the board. So it
listens on 127.0.0.1 only, and it refuses requests whose `Host` or `Origin` is
not local (this stops other web sites and DNS rebinding). Do not expose it to a
network you do not trust.

## MCP tools

| tool | what it does |
|---|---|
| `attach` / `detach` | a session joins the board's agent list with a name, project, branch and a line about its task |
| `wait_for_turn` | waits for the next turn for this agent (the one the user picked next to Talk); returns the timeline, the net diff, and, if there are freehand strokes, a crop of the area around them with short-id badges |
| `get_turn` | reads turn N again |
| `get_board` | the whole board as text, one line per shape, plus the user's view and the shapes in it |
| `get_board_image` | PNG of the user's view (default), the whole page, some shapes, or an area, with short-id badges |
| `create_diagram` | nodes, edges and groups; the server lays them out with dagre and draws each component kind (database, queue, cache, …) as its own outline |
| `create_sequence` | sequence diagrams: participants, lifelines, numbered sync/async/reply messages |
| `create_table` | a titled frame with one shape per cell (records, wire formats) |
| `mark` | pen marks on shapes without changing them: encircle, underline, strike, cross, tick, bracket, highlight, callout, numbered steps |
| `create_shapes` | boxes, ellipses, text, notes, frames, lines (smooth splines), and arrows bound to shapes (bend, heads, elbow, sides, label position) |
| `update_shapes` / `delete_shapes` | by short id |
| `play_flow` | walks through a path step by step: hint outline, a laser along each arrow, a caption; changes nothing |
| `new_page` / `go_to_page` | one page per topic; switches the user's view too |
| `zoom_to` | moves the user's view to some shapes |
| `say` | shows a message on the board |

## A turn, as Claude sees it

```
[turn 1, 12.4s, 2026-12-10T10:26:53.625Z]

Timeline (speech in quotes; + added, ~ changed, - deleted):
0:00.0 "So the request"
0:01.4   + s1 rectangle "gateway" at (100,100) 200×100
0:01.6 "comes in here, to the gateway."
0:05.6   + s2 ellipse at (450,100) 200×100
0:05.7   + s3 arrow s1 → s2
0:06.0 "And then it goes"
0:07.4   + s4 freehand stroke at (150,324) 174×53
0:07.8 "to the auth service."

Net change in this turn:
+ s1 rectangle "gateway" at (100,100) 200×100
...
```

## Layout

- `src/session.ts`: recording, gesture merging, WebSocket link
- `src/board.ts`: tldraw records to JSON; applies Claude's edits as "remote" changes
- `server/state.ts`: board mirror, turns on disk, calls into the browser
- `server/describe.ts`: records to text, timeline merge, net diff
- `server/layout.ts`: `create_diagram` layout (dagre), node sizes, edge bends
- `src/kinds.tsx`: component kinds as custom geo outlines, their icons, and the toolbar
- `src/flow.ts`: `play_flow` in the browser (hinting, laser scribbles, captions)
- `skills/talk-and-draw/patterns.md`: how to draw common system design patterns
- `server/agents.ts`: attached agents, the picked one, and each agent's place in the turn list
- `server/structures.ts`: sequence diagram and table layout
- `server/marks.ts`: the pen strokes of `mark`, computed from the targets' bounds
- `server/strokes.ts`: reads freehand strokes: form (line, circle, arrow, bracket, …) and relations (around, from/to, pointing at, under, over)
- `shared/geom.ts`: path simplification (Ramer–Douglas–Peucker)
- `server/ids.ts`: tldraw id ↔ short id map
- `server/mcp.ts`: MCP tools
- `data/`: `ids.json`, `board.json`, `turns/NNNN.{webm,json,ops.json,png}`

## License

MIT, see [LICENSE](LICENSE).

The whiteboard is built on the [tldraw SDK](https://tldraw.dev), which has its
own license: it is free for development and shows a tldraw watermark; a
production deployment needs a tldraw license key. See
[tldraw's license](https://github.com/tldraw/tldraw/blob/main/LICENSE.md).
