# AI Debug Agent (Phase 1) — Design Doc

## Intent & why
Add an AI agent to cnc-simulator for debugging programs the user loads, modeled
on CIMCO Edit AI (https://www.cimco.com/2026/news/cimco-edit-ai/): the real
sim/collision engine stays the verifier; the AI reads/explains/edits code and
the user approves. Ship as an MCP server inside the app (so any MCP-capable
client, e.g. Claude Desktop, can connect — the same mechanism CIMCO uses) plus
a minimal built-in chat panel that drives that same server, so the feature
works without installing a separate AI app.

## Customer / use case
Stated by the requester: "want it for debugging programs I load there" — a
cnc-simulator user with a loaded program that has diagnostics, alarms, or
collisions, who wants AI help understanding and fixing it inline, in the app.

## Goals (v1)
- Expose the verification ground truth that already exists — `simulate()`'s
  diagnostics/alarms and `collisionsOf()`'s holder/chuck/tailstock checks — to
  an AI agent as read tools.
- Let the agent: read the active document's program text; read its current
  diagnostics and collisions; explain a diagnostic/alarm in plain language;
  propose and apply an edit to the open program; trigger a re-simulation; and
  report diagnostic/collision counts before vs. after the edit.
- Ship as an MCP server inside the Electron main process, started on demand
  from the Help menu ("Connect AI Agent"), matching CIMCO Edit AI's own
  mechanism — any MCP-capable external client can attach to it.
- Also ship a minimal built-in chat panel (so the feature works without a
  separate AI app) that talks to the exact same MCP tool set, using either:
  - the user's own cloud API key (Anthropic, or an OpenAI-compatible
    endpoint), stored via Electron's `safeStorage`, decrypted only inside the
    main process to make a request; or
  - a local Ollama model at `http://localhost:11434`, no key, no network call
    leaving the machine.
  Picked once in a small Settings panel. Both paths call the same MCP tools,
  so there is one implementation of "what the agent can do," not two.
- Let the user attach an image to a chat message — a photo of the actual
  part/machine (something looks wrong on the real cut) or a reference
  drawing/print (what the program is supposed to produce) — so the agent
  can look at it alongside the program text and diagnostics when answering.
- Never let the agent itself decide something is safe: every verification
  claim comes from a fresh call into the existing `simulate()`/
  `collisionsOf()` functions, the same ones a human triggers by clicking
  "Run." The agent only reads their output.
- Edits land through the same CodeMirror instance the user types in
  (`ProgramEditor.tsx`'s imperative handle / a full-document replace
  dispatched the same way), so the existing Undo (`history()` extension,
  Ctrl+Z) is the user's safety net — no separate accept/reject UI for v1.

## Non-goals (v1)
- Attaching non-image files (STL, PDF manuals, setup files) to the chat —
  images only for v1; the use case given is "photo of the part" or
  "reference drawing," not arbitrary document upload.
- Toolpath optimization / retract-removal (CIMCO's other feature) —
  debugging only, per the stated use case.
- Generating a program from scratch via the agent — this is an edit/explain/
  troubleshoot loop over a program the user already loaded, not a generator.
- The browser/web build (`src/server/server.ts`, the hosted demo). MCP needs
  a local process and `safeStorage`-grade secret storage; v1 targets the
  Electron desktop build only.
- Multi-window / multi-document agent context — the agent operates on the
  active tab's document only.
- Any change to `ProgramEditor.tsx`'s look or layout — that's phase 2
  (editor UI reskin toward CIMCO Edit's look), a separate design doc.

## Anti-goals
- Reporting "fixed" without the diagnostic/collision counts actually being
  re-checked by the real engine after an edit.
- An edit that's silently auto-saved — the user must still explicitly Save,
  same as any manual edit today.
- Sending program text to a cloud provider when the user picked the local/
  Ollama path, or vice versa — the two paths must be fully separate code
  paths with no accidental fallback from local to cloud. This applies to
  attached images too: an image never leaves the machine on the local path.

## Constraints (from the existing codebase)
- IPC pattern is already fixed by `src/preload/api.ts` + `src/main/main.ts`:
  a `CHANNELS` map, `ipcMain.handle`, a typed `CncApi` the preload exposes
  with `contextIsolation: true, sandbox: true`. New agent IPC follows this
  same shape rather than introducing a new one.
- `simulate()` (`src/core/interp/simulate.ts`) takes a `SimulationInput`
  (text, control, machine, tools, alarms, workOffsets, toolOffsets, options)
  and returns diagnostics/moves — already callable with whatever the active
  document's current config is; no change needed to call it from a tool
  handler, as long as that handler can reach the active document's config.
- Diagnostics are typed (`DiagnosticCode` union in `diagnostics.ts`) with
  i18n keys (`diag.<code>`) — the agent's "explain" tool returns the same
  translated text the UI shows (via the existing `t('diag.<code>', params)`
  and `catalogAlarm`/`machineAlarm` lookups), not a re-derived explanation, so
  wording matches what `Messages.tsx` already shows the user.
- Collisions come from `collisionsOf()` (`collisions.ts`) — a separate data
  shape from diagnostics, so they need their own tool (`get_collisions`)
  distinct from `get_diagnostics`.
- No MCP SDK or LLM client dependency exists in this repo yet. Sibling
  project cnc-saas already has `claudeClient.ts`/`ollamaClient.ts`/
  `groqClient.ts` — mirror that cloud/local split pattern rather than
  inventing a new one.
- License: this repo is GPL-3.0-or-later. The MCP SDK
  (`@modelcontextprotocol/sdk`, expected MIT) and any HTTP client used for
  the cloud/Ollama calls must be confirmed GPL-compatible before adding —
  same discipline the cnc-saas design doc used for OpenCAMLib/CAMotics.

## Approaches considered
1. **In-app-only chat panel, no MCP**, hand-rolled dual client calling
   tool-functions directly in the renderer. Rejected as the sole approach:
   doesn't give the literal CIMCO-style "connect your own AI agent" hookup
   that was asked to be cloned.
2. **AI-SDK dependency** (Vercel AI SDK / LangChain) for provider
   abstraction. Rejected for v1: pulls in a multi-provider abstraction for a
   problem (two providers) small enough to hand-roll, adds a license-check
   surface for no clear win.
3. **[Selected] MCP server exposing simulator tools (cloning CIMCO's
   mechanism) + a minimal built-in chat panel that is just one more client
   of that same server**, using the user's own cloud key or local Ollama.
   Gives the literal external-agent hookup that was asked for, and the
   convenience of not needing a second app, from one tool implementation.

## Decided architecture

**MCP server (new, `src/main/mcp/`):**
- Runs inside the Electron main process, started/stopped from the Help menu
  → "Connect AI Agent" (new item next to Tour/Shortcuts in `main.ts`'s help
  submenu and `HelpMenu.tsx`'s dropdown).
- Transport: local stdio or a loopback-only local socket, whichever
  `@modelcontextprotocol/sdk`'s Node server support makes simplest inside an
  Electron main process — never exposed beyond localhost.
- Tools exposed (read tools return the active tab's current state; the edit
  and resim tools act on it):
  - `get_program` — current document's text, machine id, control id.
  - `get_diagnostics` — runs `parseProgram`+`simulate()` with the active
    document's current config, returns the same `Diagnostic[]` the Messages
    panel shows, translated via the existing i18n.
  - `get_collisions` — runs `collisionsOf()` against the active document's
    current setup, returns holder/chuck/tailstock collisions.
  - `explain_diagnostic` — given a diagnostic code/line, returns its
    translated message plus the alarm catalog text if mapped.
  - `apply_edit` — replaces the document text (full-text replace, simplest
    and correct given CodeMirror's own diffing on `dispatch`), routed through
    the same `EditorHandle` the UI already uses, so Undo covers it.
  - `rerun_simulation` — explicit re-run after an edit; returns before/after
    diagnostic and collision counts so the agent (and the chat panel) report
    a real diff, never a claimed one.
- Active-tab state reachable by the main process via a new IPC channel pair
  (e.g. `CHANNELS.agentState`) the renderer pushes on every edit/tab-switch —
  same push pattern already used for `setDirty`.
- **Builder-check resolution (my calls):**
  - `simulate()`'s inputs (`Control`/`Machine`/`ToolLibrary`/`AlarmCatalog`/
    offsets, from `loadBundled`/`Workspace.tsx`) and `collisionsOf()`'s
    inputs (`Setup`/`stockZero`/`lathe`) are renderer-only state with no
    equivalent in main. Tool handlers do **not** reimplement or duplicate
    that state in main — they proxy each call to the renderer over a new
    main→renderer request/reply IPC (a correlation-id round trip: main
    sends a request id via `webContents.send`, the renderer runs the exact
    same memoized `simulate`/`collisionsOf` `Messages.tsx` already uses and
    replies via a dedicated `ipcMain.handle` carrying that id). This keeps
    one source of truth; the agent can never see a result that drifts from
    what the UI shows.
  - `EditorHandle` (`ProgramEditor.tsx`) has no full-document-replace method
    today — the current whole-program swap remounts the component with a
    new `key`, which creates a fresh `EditorState` and loses Undo history.
    Add `replaceAll(text: string)` to `EditorHandle`, dispatching one
    CodeMirror transaction (`{changes: {from: 0, to: doc.length, insert:
    text}}`) against the live `EditorView` — this is what `apply_edit`
    calls, so the existing `history()` extension (and therefore Ctrl+Z)
    actually covers an agent edit, which the doc's safety claim depends on.
  - Multi-window: tools act on `BrowserWindow.getFocusedWindow()`'s active
    tab, same fallback already used by `openProgramFromMenu` in `main.ts`.
    No per-call window/tab identifier in v1.

**Built-in chat panel (new, `src/renderer/components/AgentChat.tsx`):**
- A dockable panel next to `Messages.tsx` (reuses its `.block` styling).
- Also just an MCP client: it opens the same local server the Help menu
  starts, so tool list and behavior are identical whether an external AI
  client or this panel drives it.
- Settings (new small panel, reachable from the Settings menu): pick cloud
  or local.
  - Cloud: API key field, stored via `safeStorage.encryptString` in main;
    the renderer never sees the key.
  - Local: Ollama base URL (default `http://localhost:11434`), model name.
- The chat loop (send message → get tool_calls → run MCP tool → feed result
  back → repeat until a plain text reply) lives in the main process: the
  renderer only sends the user's chat text and receives assistant messages/
  tool-call summaries to render; it never makes the network call itself.
- **Image attachments:** a drag-drop/file-picker attach button on the chat
  input, image only (png/jpg), shown as a thumbnail before sending. The
  renderer reads the file and sends its bytes to main alongside the chat
  text over the same request channel; main includes it as multimodal
  content in the request to whichever provider is active.
  - Cloud path: sent as image content in the Anthropic/OpenAI-compatible
    message, same as the text.
  - Local path: only usable with a vision-capable Ollama model (e.g.
    llava, qwen2-vl); if the configured model isn't vision-capable, the
    attach button is disabled with a message saying why, rather than
    silently dropping the image or sending it anyway.
  - Image bytes are never written to disk and never cross any boundary
    beyond "renderer → main → the one active provider's request."

**Pre-build verification (do before writing code, not after):**
- Confirm `@modelcontextprotocol/sdk`'s license is GPL-3.0-compatible
  (expected MIT — verify in its own repo).
  **Result:** `@modelcontextprotocol/sdk` confirmed MIT-licensed (verified in
  its own `package.json`/`LICENSE`, and independently re-confirmed during the
  final whole-branch review), GPL-3.0-compatible.
- Confirm whichever HTTP client makes the Anthropic/Ollama calls is
  license-clean; prefer native `fetch` (already available in modern
  Node/Electron) over a new dependency if it covers the need.
- Decide stdio vs. local-socket MCP transport based on what the SDK's Node
  server examples actually support cleanly inside an Electron main process.

## What's left to the builder
- Exact MCP tool JSON schemas (input/output shapes for each of the 6 tools
  above).
- Exact settings-panel UI/placement (new dialog vs. a tab in an existing
  settings surface — none exists yet; `menu.settings` currently only has
  language).
- Chat panel's exact message rendering (plain text vs. showing tool-call
  steps inline, closer to how CIMCO's post describes the agent narrating its
  actions).
- Whether `apply_edit` should support a partial/line-range replace in
  addition to full-text replace, if full-text proves too coarse once built.
- Error/timeout handling when the cloud API or local Ollama is unreachable.
