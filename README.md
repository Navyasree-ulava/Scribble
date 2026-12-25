# Scribble

Scribble is a **real-time collaborative whiteboard with built-in AI**. Multiple people draw on one shared canvas over WebSockets, and an LLM (Gemini or Grok) can generate diagrams from a sentence, tidy rough sketches, suggest what to draw next, and summarise the board.

![A flow diagram on the Scribble canvas](docs/screenshots/canvas.png)

| AI preview before anything is added | Dark mode |
| --- | --- |
| ![Dashed preview of an AI generated diagram](docs/screenshots/ai-preview.png) | ![The same board in dark mode](docs/screenshots/dark.png) |

![The homepage](docs/screenshots/home.png)

## Features

**Canvas** (built to feel like Excalidraw)
- Hand-drawn look with roughjs, with a stable seed so a shape looks the same for everyone and never jitters
- Rectangle, diamond, ellipse, arrow, line, freehand, text and eraser, plus select and hand tools
- Select, move, resize (8 handles), drag arrow endpoints, marquee select, shift to add to a selection
- Stroke colour, background, stroke width and sloppiness, applied to the selection or the next shape
- Infinite canvas with scroll to pan, Ctrl and scroll to zoom, space and drag to pan, zoom to fit
- Undo and redo, copy, paste and duplicate, arrow key nudging, double click to add or edit text
- Dark mode, export to PNG, shareable link, keyboard shortcuts for every tool (press the menu, then Keyboard shortcuts)
- Drawing never flickers: each frame is painted once per animation frame, and a new shape is shown instantly and only matched with the server's copy afterwards

**Collaboration**
- Real-time shared canvas over native WebSockets, including moves, resizes and restyles
- Automatic reconnect. Anything drawn while offline is kept and synced when the connection returns
- JWT auth, rooms by slug, full drawing history loaded on join
- Signed-out visitors are sent to sign up, then straight to their boards

**AI (Gemini or Grok)**
| Feature | What it does |
| --- | --- |
| **Text to diagram** | "user login flow with 3 steps" becomes boxes, labels and arrows laid out in free space |
| **Suggest next** | Reads the board and proposes the next few elements of the flow |
| **Clean up sketch** | Recognises rough pencil strokes (rectangles, circles, lines, arrows) and snaps them to clean shapes |
| **Explain board** | Summarises what the board shows and extracts action items |

AI output is always shown as a **dashed preview**. Nothing reaches the shared board until a user clicks **Accept**, and accepted shapes go through the same validated WebSocket path as hand-drawn ones.

## Architecture

```
apps/
  frontend/      Next.js UI (draw/Game.ts is the canvas engine, geometry.ts the pure maths, render.ts the roughjs drawing)
  http-backend/  Express: auth, rooms, history, /ai/* endpoints
  ws-backend/    ws: authenticated room broadcast
packages/
  common/        zod schemas shared by every service (shapes, WS protocol, AI input)
  db/            Prisma + Postgres
```

### How the AI features are built
- **Server-side only.** The browser calls `/ai/*`; the API key never leaves the backend.
- **The server reads the board itself** from the database rather than trusting a client-supplied copy.
- **Provider agnostic.** A small OpenAI-compatible client (`llm.ts`) works with Gemini or Grok, chosen by which API key is set, so switching providers needs no code change.
- **Structured outputs.** Every call sends a JSON schema generated from a zod schema, and the reply is parsed and re-validated with the same schema, so the response is typed JSON, not text to be scraped.
- **Model output is untrusted.** Results are clamped to the viewport and re-validated against the shared `ShapeSchema` before being returned. Anything invalid is dropped.
- **Cleanup keeps geometry deterministic.** The model only *classifies* each stroke (rect / circle / line / arrow / keep); the clean shape is computed from the stroke's own bounding box, so the AI cannot move or resize what the user drew.
- **Prompt-injection aware.** Board text is passed inside `<board>` tags and flagged as data, and output is schema-constrained, so text on the canvas cannot make the model emit anything but shapes.
- **Cost and abuse controls.** Per-user rate limit (12 AI calls/min), bounded board size sent to the model, long strokes down-sampled, and a request timeout.
- **Error handling.** Provider errors, quota limits, timeouts and bad output map to clear user-facing messages, and the API key never appears in them.

### Security model
- WebSocket messages are validated against `WsClientMessageSchema`; invalid or oversized payloads are rejected.
- Joining requires the room to exist; drawing and erasing require room membership.
- Deletes are scoped to the room (`id` **and** `roomId`), so a member of one room cannot erase another room's shapes.
- Stored shapes are re-serialised from the validated object, so no extra client-supplied fields are persisted.
- Room history (`/chats/:roomId`) requires authentication.

## Tech Stack
- **Frontend:** Next.js, React, Tailwind
- **Backend:** Node.js, Express, `ws`, Prisma, PostgreSQL
- **AI:** Google Gemini or xAI Grok through their OpenAI-compatible APIs
- **Tooling:** TurboRepo, pnpm, TypeScript, zod, Vitest, GitHub Actions

## Setup

```bash
git clone https://github.com/yourusername/Scribble.git
cd Scribble
pnpm install
cp .env.example .env     # fill in DATABASE_URL, JWT_SECRET and GEMINI_API_KEY or XAI_API_KEY
pnpm --filter @repo/db exec prisma migrate deploy
pnpm dev
```

For the AI features set `GEMINI_API_KEY` (free key from Google AI Studio) or
`XAI_API_KEY` (Grok). Without a key everything except the AI panel still works.

## Tests

```bash
pnpm turbo run build --filter=@repo/common   # backend tests import its build
pnpm --filter http-backend test
pnpm --filter frontend test
```

The suite covers shape and protocol validation, board-to-prompt serialisation,
the provider client (selection, schema checks, error mapping), AI-output-to-canvas conversion (clamping, degenerate shapes, NaN input),
sketch-cleanup geometry and the rate limiter. The frontend suite covers the canvas geometry: bounds, hit testing, resizing, endpoint editing and stroke simplification. None of it needs an API key, since the model calls are faked.

See [DEPLOYMENT.md](./DEPLOYMENT.md) for Vercel + Railway deployment.
