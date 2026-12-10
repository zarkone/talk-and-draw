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
2. Call `get_board` once. It says if the whiteboard is open in a browser, and
   what is already on it.
3. Tell the user, in one line, that you are listening. Use `say` too, so they
   see it on the board.

## The loop

1. Call `wait_for_turn` (default timeout 240 s). If it returns "no new turn",
   call it again. Do not stop the loop on your own.
2. Read the turn (see "Reading a turn").
3. Do the work: read code, search, run read-only commands, as the question needs.
4. Answer in your reply, **and** put the answer on the board when a picture
   helps (see "Drawing"). Use `say` for a one-line summary the user sees on the board.
5. Go back to step 1.

Stop the loop only when the user tells you to.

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
- **Image**: comes with the turn only when it has freehand strokes. The text
  for a freehand stroke is just its box ("freehand stroke at (x,y) w×h"), so
  look at the image to see what it is: a circle, a bracket, a tick, a word.

How to read the gestures:

- A freehand mark next to "here" / "somewhere here" marks **where** to draw.
  Put your drawing in the empty space next to it. Do not draw over it.
- A long wavy or straight line often divides the board. Keep your drawing on
  the side the user points to.
- An arrow pointing at a shape plus a question ("what is this?") asks about
  that shape. The arrow text gives the target (`arrow (x,y) → s19`). If the
  target is a frame or a big area, the tip may be on a box near the frame
  edge: call `get_board_image` for the area and check before you answer. If it
  is still unclear, say which shape you chose and why.
- If the speech is garbled (local transcription can mishear names and code
  words), use the board and the repository to guess the meaning, and say what
  you assumed.

## Drawing

Tools: `create_shapes`, `update_shapes`, `delete_shapes`, `get_board`,
`get_board_image`, `say`.

- **Look before you place.** Call `get_board` and choose empty space. Page
  coordinates; y grows downward. Leave about 80 px from the user's shapes.
- **Use refs** in one `create_shapes` call, so arrows can connect shapes
  created in the same call: `{"ref": "api", ...}`, then `{"type": "arrow", "from": "api", "to": "db"}`.
- **Frames** group parts (for example "Browser", "Server"). Create the frame,
  then shapes inside its area; tldraw makes them children of the frame.
- **Labels**: short. Two lines at most in a box: a name, then a few words. Box
  sizes about 260×110 for two lines at size `s`. Arrow labels: one or two
  words, more only when the gap between the shapes is wide.
- **Colors**: one meaning per color, and say what it means (for example blue =
  frontend, green = backend, violet = Claude, red = network calls).
- **Simple first.** For "draw the architecture", start with the main processes
  or modules (4–7 boxes), not one box per file. Offer the detailed view after.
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
- If a tool says a shape "is not on the board", the user deleted it. Call
  `get_board` and continue with what is there. Do not recreate it unless asked.
- If the board gets messy with your shapes, offer to clean up your own shapes.
- If a call fails with "whiteboard is not open", ask the user to open the page.

## Setup (tell the user if the tools are missing)

The board runs from the talk-and-draw repo:

```sh
cd ~/code/talk-and-draw && nix develop -c npm run dev
# whiteboard: http://localhost:5151   MCP endpoint: http://localhost:7311/mcp
```

Connect Claude Code once, for all repos:

```sh
claude mcp add -s user --transport http talk-and-draw http://localhost:7311/mcp
```

Then restart Claude Code, or reconnect `talk-and-draw` in `/mcp`. If the server
is listed as disabled, check `disabledMcpjsonServers` in
`.claude/settings.local.json`.
