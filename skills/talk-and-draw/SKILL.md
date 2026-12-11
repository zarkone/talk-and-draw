---
name: talk-and-draw
description: Work with the user on the shared talk-and-draw whiteboard. The user talks and draws in turns (push-to-talk); you read each turn over the talk-and-draw MCP tools, answer, and draw on the board. Use when the user says "listen to the board", "check the board", "let's draw", or asks questions about this repo while drawing.
---

# Talk and draw

The user has a tldraw whiteboard open on one screen and you on the other. They
tap Space, talk and draw at the same time, and tap Space again. That is one
**turn**. You read turns with the `talk-and-draw` MCP tools, answer, and draw
back. Usually the questions are about the repository you are working in.

## Before you start

1. Make sure the tools exist: `mcp__talk-and-draw__wait_for_turn` and the others.
   If they do not, tell the user how to connect (see "Setup" below) and stop.
2. **Attach.** Call `attach` with:
   - `name`: short, and different from the user's other sessions. Use the
     repo and the topic, e.g. `anysync-crdt`, `ui-review`.
   - `project`: the repository directory name.
   - `branch`: from `git branch --show-current`.
   - `about`: one line about what this session works on.
   The board lists attached agents; the user picks the one that gets their
   turns with a radio button next to Talk. If `attach` says the turns go to
   another agent, tell the user to pick you in the board.
3. Call `get_board` once. It says if the whiteboard is open in a browser, and
   what is already on it.
4. Tell the user, in one line, that you are listening. Use `say` (with
   `agent` set to your name) too, so they see it on the board.

## The loop

1. Call `wait_for_turn` with `agent` = your name and `after` = the number of
   the last turn you received (`[turn N, …]`; omit it on the first call).
   Default timeout 240 s. If it returns "no new turn", call it again. Do not
   stop the loop on your own. You get only the turns recorded while the user
   had picked you. Make one call at a time: a new call ends your older one.
2. Read the turn (see "Reading a turn").
3. Do the work: read code, search, run read-only commands, as the question needs.
4. Answer in your reply, **and** put the answer on the board when a picture
   helps (see "Drawing"). Use `say` for a one-line summary the user sees on the board.
5. Go back to step 1.

Stop the loop only when the user tells you to. Then call `detach`, so the
board does not list you any more.

## Reading a turn

A turn has three parts:

```
Timeline (speech in quotes; + added, ~ changed, - deleted):
0:01.2 "so the request comes in here"
0:03.4   + s1 rectangle "API gateway" at (120,80) 200×100
0:06.0 "and goes to"
0:06.5   + s3 arrow s1 → s2

Net change in this turn:
+ s1 rectangle "API gateway" ...
```

- **Timeline**: speech and board changes in time order. "this", "here", "that
  one" almost always mean the change next to the words in the timeline.
- **Net change**: the end result of the turn. Use it as the truth for what is
  on the board now.
- **Freehand strokes** come with a reading of their form and of what they
  touch, plus their path (up to 16 points; the first point is where the pen
  went down). Examples:

  ```
  + s8  freehand oval around s1
  + s10 freehand arrow from s2 pointing at s5
  + s11 freehand stroke: arrowhead of s10
  + s12 freehand horizontal line under s4 (underlines it)
  + s13 freehand cross (X) over s3
  + s16 freehand bracket groups s6, s7 (opens right)
  + s17 freehand curve from s3 to s4, bulges down
  ```

  Forms: dot, horizontal/vertical/diagonal line, curve, wavy line, zigzag
  (scribble), V, tick (✓), bracket, arrow, circle, oval, box, closed loop,
  cross (X). Relations: around, from/to, pointing at/toward, under, over,
  groups, on, inside, left of/right of/above/below.
  The reading is a guess from geometry. Check it against the words.
- **Image**: comes with the turn when it has freehand strokes. It shows the
  area around the strokes, sharp, with purple badges for short ids (a stroke's
  badge sits where it starts). Look at it for handwriting, sketches, and when
  the reading and the words do not fit.

- **Pointing** comes in the timeline too, between the words:

  ```
  0:01.2   ☞ points at s3 database "Orders DB"     ← the pointer rested there
  0:02.2   ☞ points at empty space (446,530)
  0:03.2–0:04.3   ⌁ laser closed loop around s4      ← the laser pointer (key k)
  ```

  A `☞` or `⌁` next to "this", "that one" or "here" names the shape, the same
  as a drawn mark does. The laser leaves nothing on the board.
- **The user's view**: the turn ends with `User's view: (x,y) w×h at 74%; in
  view: s1, s2, …`. When the words do not say which shape, prefer one in view.

How to read the gestures:

- A freehand mark next to "here" / "somewhere here" marks **where** to draw.
  Put your drawing in the empty space next to it. Do not draw over it.
- A long wavy or straight line often divides the board. Keep your drawing on
  the side the user points to.
- A circle around shapes plus "these" names those shapes.
- A cross or a scribble over a shape, or a strike-through line, usually means
  "remove this" or "this is wrong". A tick means "yes, this one" or "done".
- An arrow pointing at a shape plus a question ("what is this?") asks about
  that shape. The text gives the target (`arrow (x,y) → s19`, or `freehand
  arrow … pointing at s19`). If the
  target is a frame or a big area, the tip may be on a box near the frame
  edge: call `get_board_image` for the area and check before you answer. If it
  is still unclear, say which shape you chose and why.
- If the speech is garbled (local transcription can mishear names and code
  words), use the board and the repository to guess the meaning, and say what
  you assumed.

## Drawing

Tools: `create_diagram`, `create_sequence`, `create_table`, `mark`, `play_flow`, `create_shapes`, `update_shapes`, `delete_shapes`,
`get_board`, `get_board_image`, `new_page`, `go_to_page`, `zoom_to`, `say`.

- **Patterns**: for a question about a system design pattern (cache-aside,
  outbox, CQRS, saga, circuit breaker, rate limiter, …), read
  `patterns.md` next to this file. It says what to draw, what to mark, which
  flow to play, and the pitfall to name.
- **Explain with a flow.** After you draw (or on the user's own diagram),
  `play_flow` walks through the path: each step outlines its shapes, runs a
  laser along its arrows, and shows a one-sentence caption. 3–7 steps, one
  arrow (and the shape it reaches) per step. It changes nothing on the board.
  Say the same steps in your reply, so the user can read them again.
- **Pick the diagram type from the question:**

  | The question is about | Draw |
  |---|---|
  | parts and how they connect (architecture, data flow) | `create_diagram` |
  | the order of messages (protocol, handshake, request over time, retries) | `create_sequence` |
  | the states of one thing and what moves it between them (lifecycle) | `create_diagram` with kinds `start`, `state`, `end` (and `decision`); edges are transitions, labelled with the event; an edge from a state to itself is a loop |
  | the fields of a record (struct, wire format, DB row, config, comparison) | `create_table` |
  | the order of steps on a diagram that exists | `mark` with `steps`, ids in order |

- **Sequence diagrams**: participants take the same kinds as diagram nodes.
  Message styles: `sync` (a call), `async` (nobody waits), `reply` (dashed).
  Messages are numbered; say "at step 3 …" in your answer.
- **Tables**: every cell is a shape (`row 2/1` = row 2, column 1), so you
  can point at a field with an arrow, or `mark` it.
- **Diagrams: use `create_diagram`.** For anything with more than 3 boxes,
  give nodes, edges and groups, and let the server lay them out. Do not
  compute coordinates yourself. It places the diagram in free space and moves
  the user's view to it.
  - Pick a **kind** for each node; the kind is the first thing the eye reads:
    `service`, `worker` (many instances), `database`, `cache`, `queue`
    (queues, logs, topics), `storage` (object/file storage), `client`, `user`,
    `gateway`, `balancer`, `external` (third parties), `box`.
  - **Edge style**: `sync` (a call, solid), `async` (events and messages,
    dashed), `two-way`, `plain`. Add a second edge in the other direction for
    a response that matters; the server bends the pair apart.
  - **Groups** are dashed boundaries with a title: a service boundary, a
    network, a team, a process.
  - `label` is 1–3 words; `detail` is an optional second line (tech or role).
  - `direction: "down"` for layered stacks and hierarchies; `right` (the
    default) for request flows and pipelines.
  - Use `new_page` in the same call for a new topic.
- `get_board` names kinds directly (`s7 database "Orders DB"`), and the user
  has the same kinds in the toolbar, so their drawings use them too.

- **Draw where the user looks.** `create_diagram`, `create_sequence` and
  `create_table` go to free space inside the user's view by themselves, and
  move the view only when nothing fits. For `create_shapes`, take the view
  from `get_board` and place inside it.
- **Look before you place.** Call `get_board` and choose empty space. Page
  coordinates; y grows downward. Leave about 80 px from the user's shapes.
- **Small additions** (a note, one box, an arrow to the user's shape): use
  `create_shapes`, which also takes the kinds as `geo` values.
- **Use refs** in one `create_shapes` call, so arrows can connect shapes
  created in the same call: `{"ref": "api", ...}`, then `{"type": "arrow", "from": "api", "to": "db"}`.
- **Frames** group parts (for example "Browser", "Server"). Create the frame,
  then shapes inside its area; tldraw makes them children of the frame.
- **Labels**: short. Two lines at most in a box: a name, then a few words. Box
  sizes about 260×110 for two lines at size `s`. Arrow labels: one or two
  words, more only when the gap between the shapes is wide.
- **Arrow styles carry meaning.** Use them, and keep one meaning each:
  - solid = a synchronous call; `dash: "dashed"` = async (events, queues, callbacks).
  - `end_head: "none"` = a plain connection; `start_head` + `end_head` = two-way.
  - `bend` (±40 is gentle) separates a request from its response between the
    same two shapes, and routes around shapes. Positive bulges to the right of
    the direction of travel.
  - `kind: "elbow"` with `from_side` / `to_side` for tidy right-angle diagrams.
- **Mark, do not redraw.** To point at parts of a diagram (the user's or
  yours) while you explain, use `mark`. It draws pen strokes around or on the
  shapes and never changes them:
  - `encircle` + label: "these belong together" (one transaction, one service).
  - `bracket` + label + side: a group along one side of a column or row.
  - `underline` / `highlight`: "look here".
  - `strike` / `cross`: wrong, removed, do not do this.
  - `tick`: yes, done, this one.
  - `callout` + label: a short remark with a curved arrow to the shape.
  - `steps`: numbered discs 1, 2, 3 … on arrows or shapes, in the order given.
  Delete your marks (by the ids `mark` returns) when the topic moves on.
- **Free drawing**: `create_shapes` with `type: "stroke"` (a hand-drawn pen
  stroke through points every ~5 px, `highlight: true` for the highlighter) or
  `type: "line"` (a clean smooth curve through a few points).
- **One page per topic.** When a new topic starts, or the page is full, call
  `new_page` with a short title. `go_to_page` returns to an older one.
- **Show what you explain.** `zoom_to` moves the user's view to the shapes
  you are talking about.
- **Colors**: one meaning per color, and say what it means (for example blue =
  frontend, green = backend, violet = Claude, red = network calls).
- **Simple first.** For "draw the architecture", start with the main processes
  or modules (4–7 boxes), not one box per file. Offer the detailed view after.
- **See what the user sees**: `get_board_image` with no arguments shows their
  view; `whole_page: true` shows the whole page.
- **Check your drawing.** After you draw anything bigger than a note, call
  `get_board_image` with the ids you created and fix overlaps or labels that
  collide.
- **Answers on the board**: a sticky note (`type: "note"`) next to the thing
  asked about, with 2–4 short lines. Put long explanations in your reply, not on
  the board.

## Rules

- **Never move, change or delete the user's shapes** unless they ask you to.
  You may change or delete your own shapes. Your shapes are the ones that
  `create_shapes` returned ids for.
- Shape ids (s1, s2, …) are stable for the life of the board. Use them in your
  replies so the user can find things: "the box s42 (Board server)".
- If a tool says a shape "is not on the current page", the user deleted it or
  it is on another page. Call `get_board` and continue with what is there. Do
  not recreate it unless asked.
- If the board gets messy with your shapes, offer to clean up your own shapes.
- If a call fails with "whiteboard is not open", ask the user to open the page.

## Setup (tell the user if the tools are missing)

The board runs from the talk-and-draw repo:

```sh
cd <path-to>/talk-and-draw && nix develop -c npm run dev
# whiteboard: http://localhost:5151   MCP endpoint: http://localhost:7311/mcp
```

Connect Claude Code once, for all repos:

```sh
claude mcp add -s user --transport http talk-and-draw http://localhost:7311/mcp
```

Then restart Claude Code, or reconnect `talk-and-draw` in `/mcp`. If the server
is listed as disabled, check `disabledMcpjsonServers` in
`.claude/settings.local.json`.
