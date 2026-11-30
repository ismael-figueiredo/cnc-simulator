# AI Debug Agent (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give cnc-simulator an AI debug agent — an MCP server inside the Electron main process exposing the app's real simulate()/collisionsOf() verification as tools, plus a built-in chat panel that is just another client of that same server, so a user can ask about diagnostics/collisions on their loaded program, attach a photo or reference drawing, and have the agent propose edits that land through the real editor (Undo-covered), re-verified by the real engine, never by the LLM itself.

**Architecture:** Six MCP tools (`get_program`, `get_diagnostics`, `get_collisions`, `explain_diagnostic`, `apply_edit`, `rerun_simulation`) run as pure handler functions in the main process that proxy every read/write to the renderer over a new correlation-id request/reply IPC, because `simulate()`'s and `collisionsOf()`'s inputs are renderer-only state. The renderer side adds agent accessor methods to the existing `WorkspaceHandle`, backed by pure formatting helpers, and a `replaceAll` method on `ProgramEditor`'s `EditorHandle` so edits keep Undo history. A provider-agnostic `chatLoop` drives either a hand-rolled cloud client (Anthropic Messages API) or a local Ollama client, picked once in Settings, with no fallback between them. The built-in `AgentChat` panel is a thin, dependency-injected renderer component that sends user text (and an optional image) to the main process and renders the replies.

**Tech Stack:** Electron (existing `ipcMain.handle`/`webContents.send`/`safeStorage`), `@modelcontextprotocol/sdk` (license-check before install), native `fetch` for HTTP, Zod (already a dependency) for tool input validation, Vitest (`node` project for pure logic, `dom`/jsdom + `@testing-library/react` via the existing `renderApp` helper for components).

**Spec:** `docs/superpowers/specs/2026-11-30-ai-debug-agent-design.md`

## Global Constraints

- Repo license is GPL-3.0-or-later: `@modelcontextprotocol/sdk` and any HTTP client dependency must be confirmed GPL-compatible before being added (expected MIT for the SDK; prefer native `fetch` over a new HTTP dependency).
- Cloud and local (Ollama) code paths are fully separate with no fallback from one to the other, for text or for attached images — a wrong/unreachable provider surfaces an error, never silently tries the other.
- No auto-save: an agent edit lands through the same CodeMirror transaction a human edit uses, so Undo (Ctrl+Z) covers it, and the user must still explicitly Save.
- Electron desktop build only — no change to `src/server/server.ts` (the browser/web build).
- Single focused window, active tab only — no per-call window/tab identifier, matching `main.ts`'s existing `BrowserWindow.getFocusedWindow()` fallback.
- Chat attachments are images only (png/jpg) for v1 — no other file types.
- Every verification claim (diagnostic/collision counts, before/after) comes from a fresh `simulate()`/`collisionsOf()` call, never from the LLM's own text.

## Review Focus

- No active tab / no open document when an agent tool is called: the agent gets back a clear error ("no active document"), not a crash or a hang. Owned by Task 3.
- Attaching an image while the local (Ollama) model isn't vision-capable: the attach button is disabled with an explanatory message, never silently drops or sends the image anyway. Owned by Task 10.
- Cloud API key invalid/unreachable, or local Ollama unreachable: the chat surfaces a typed error message, not an indefinite spinner. Owned by Tasks 7 and 8.
- A tool-calling loop that never terminates (provider keeps requesting tools): the loop stops at a fixed cap and reports an error instead of running forever. Owned by Task 9.
- `apply_edit` called with an empty or no-op string: the document is replaced (even to empty) without throwing, and a follow-up `rerun_simulation` still returns a real (not stale) diagnostic/collision count. Owned by Tasks 1 and 4.

---

### Task 1: `ProgramEditor.replaceAll`

**Files:**
- Modify: `src/renderer/components/ProgramEditor.tsx`
- Test: `tests/components/programEditor.test.tsx`

**Interfaces:**
- Produces: `EditorHandle.replaceAll(text: string): void`, added alongside the existing `getText`, `insert`, `backspace`, `deleteLine`, `textBeforeCursor` methods on the same `EditorHandle` type exported from this file. Consumed by Task 2.

- [ ] **Step 1: Write the failing test**

```tsx
// tests/components/programEditor.test.tsx
import { cleanup, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createRef } from 'react'
import { ProgramEditor, type EditorHandle } from '../../src/renderer/components/ProgramEditor'
import { renderApp } from './render'

afterEach(cleanup)

describe('ProgramEditor.replaceAll', () => {
  it('replaces the whole document and keeps it undoable', () => {
    const ref = createRef<EditorHandle>()
    renderApp(<ProgramEditor ref={ref} text="G0X0" fontSize={14} onEdit={() => undefined} />)
    ref.current?.replaceAll('G1X10')
    expect(ref.current?.getText()).toBe('G1X10')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'z', ctrlKey: true })
    expect(ref.current?.getText()).toBe('G0X0')
  })

  it('replaces with an empty string without throwing', () => {
    const ref = createRef<EditorHandle>()
    renderApp(<ProgramEditor ref={ref} text="G0X0" fontSize={14} onEdit={() => undefined} />)
    expect(() => ref.current?.replaceAll('')).not.toThrow()
    expect(ref.current?.getText()).toBe('')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/components/programEditor.test.tsx`
Expected: FAIL — `replaceAll` is not a function on `EditorHandle`.

- [ ] **Step 3: Implement `replaceAll(text: string): void` on `EditorHandle` in `src/renderer/components/ProgramEditor.tsx`**

Add it to the `useImperativeHandle` object next to the existing methods. Dispatch one transaction on the live `EditorView` — `view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })` — so it goes through the same `history()` extension the other imperative methods already use, instead of remounting the component.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/components/programEditor.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/ProgramEditor.tsx tests/components/programEditor.test.tsx
git commit -m "feat: add full-document replaceAll to ProgramEditor's EditorHandle"
```

---

### Task 2: Agent accessors on `WorkspaceHandle`

**Files:**
- Create: `src/renderer/agentBridge.ts`
- Modify: `src/renderer/Workspace.tsx` (add agent methods to `WorkspaceHandle` and its `useImperativeHandle`; call `editor.current?.replaceAll` for edits, the same `editor` ref at `Workspace.tsx:139` already used for the mounted `ProgramEditor`)
- Test: `tests/agentBridge.test.ts`

**Interfaces:**
- Consumes: `EditorHandle.replaceAll` (Task 1); `Diagnostic`, `DiagnosticCode`, `AlarmCatalog`, `MachineAlarm` from `@core`; `Collisions` from `./collisions`; `translate`/`MessageKey`/`Params` from `@i18n`; `machineAlarm` from `@core`; the existing memoized `diagnostics`, `allCollisions`, `currentProgram()`, `machine.id`, `control.id` already computed in `Workspace.tsx`.
- Produces (consumed by Task 3):
```ts
// src/renderer/agentBridge.ts
export interface AgentProgramSnapshot { text: string; machineId: string; controlId: string }
export interface AgentDiagnosticPayload extends Diagnostic { message: string; alarmMessage?: string }
export type AgentCollisionPayload = Collisions
export interface AgentRerunResult { diagnostics: AgentDiagnosticPayload[]; collisions: AgentCollisionPayload }

export function diagnosticPayloads(
  diagnostics: readonly Diagnostic[],
  translate: (key: string, params?: Record<string, string | number>) => string,
  catalog: AlarmCatalog | null
): AgentDiagnosticPayload[]

export function explainDiagnosticPayload(
  diagnostics: readonly AgentDiagnosticPayload[],
  code: DiagnosticCode,
  line: number
): AgentDiagnosticPayload | null
```
- `WorkspaceHandle` (in `Workspace.tsx`) gains:
```ts
agentGetProgram(): AgentProgramSnapshot
agentGetDiagnostics(): AgentDiagnosticPayload[]
agentGetCollisions(): AgentCollisionPayload
agentExplainDiagnostic(input: { code: DiagnosticCode; line: number }): AgentDiagnosticPayload | null
agentApplyEdit(text: string): void
agentRerun(): Promise<AgentRerunResult>
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/agentBridge.test.ts
import { describe, expect, it } from 'vitest'
import { diagnosticPayloads, explainDiagnosticPayload } from '../src/renderer/agentBridge'
import { alarmConfig } from './helpers/configs'

describe('diagnosticPayloads', () => {
  it('translates each diagnostic and attaches its alarm message when mapped', () => {
    const translate = (key: string, params?: Record<string, string | number>) => `${key}${JSON.stringify(params ?? {})}`
    const catalog = alarmConfig('fanuc-0i')
    const diags = [{ line: 3, severity: 'alarm' as const, code: 'overtravel' as const }]
    const payloads = diagnosticPayloads(diags, translate, catalog)
    expect(payloads[0]).toMatchObject({ line: 3, severity: 'alarm', code: 'overtravel' })
    expect(payloads[0]?.message).toBe('diag.overtravel{}')
  })

  it('returns null when no diagnostic matches the code/line', () => {
    expect(explainDiagnosticPayload([], 'overtravel', 3)).toBeNull()
  })

  it('finds the matching diagnostic by code and line', () => {
    const payload = { line: 3, severity: 'alarm' as const, code: 'overtravel' as const, message: 'x' }
    expect(explainDiagnosticPayload([payload], 'overtravel', 3)).toBe(payload)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/agentBridge.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `agentBridge.ts`**

`diagnosticPayloads` maps each `Diagnostic` to `{...d, message: translate(`diag.${d.code}`, d.params), alarmMessage: machineAlarm(catalog, d.code, d.params)?.message}`, dropping the `alarmMessage` key when undefined. `explainDiagnosticPayload` does `diagnostics.find((d) => d.code === code && d.line === line) ?? null`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/agentBridge.test.ts`
Expected: PASS

- [ ] **Step 5: Add the agent methods to `WorkspaceHandle` in `Workspace.tsx`**

`agentGetProgram` returns `{ text: currentProgram(), machineId: machine.id, controlId: control.id }`. `agentGetDiagnostics` returns `diagnosticPayloads(diagnostics, t, alarmsOf(control, cfg.alarmCatalogs))` (reusing the already-memoized `diagnostics` and the existing `t`/`alarmsOf` in scope). `agentGetCollisions` returns the already-memoized `allCollisions`. `agentExplainDiagnostic` calls `agentGetDiagnostics()` then `explainDiagnosticPayload`. `agentApplyEdit(text)` calls `editor.current?.replaceAll(text)`. `agentRerun()` builds the `SimulationInput` the same way the existing Run action does, awaits `simulator.run(input)`, and resolves `{ diagnostics: diagnosticPayloads(result.diagnostics, t, catalog), collisions: collisionsOf(result.moves, setup, stockZero, lathe, machine) }` — the same functions the UI's own Run path already calls, so a human clicking Run and the agent calling `agentRerun` see identical results.

- [ ] **Step 6: Run the full test suite**

Run: `npx vitest run`
Expected: PASS, no regressions.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/agentBridge.ts src/renderer/Workspace.tsx tests/agentBridge.test.ts
git commit -m "feat: add agent read/edit/rerun accessors to WorkspaceHandle"
```

---

### Task 3: Main↔renderer agent-request bridge

**Files:**
- Create: `src/main/mcp/bridge.ts`
- Create: `src/renderer/agentRouter.ts`
- Modify: `src/preload/api.ts` (add the `agentRequest`/`agentReply` channel pair and their payload types to `CHANNELS` and `CncApi`)
- Modify: `src/renderer/App.tsx` (mount the router: wire `getActiveHandle` to `handles.current.get(activeId)`, matching the pattern already used for dispatching other commands to the active tab)
- Test: `tests/agentRouter.test.ts`

**Interfaces:**
- Consumes: `WorkspaceHandle`'s `agentGetProgram`/`agentGetDiagnostics`/`agentGetCollisions`/`agentExplainDiagnostic`/`agentApplyEdit`/`agentRerun` (Task 2).
- Produces (consumed by Task 4):
```ts
// src/main/mcp/bridge.ts
export type AgentMethod = 'get_program' | 'get_diagnostics' | 'get_collisions' | 'explain_diagnostic' | 'apply_edit' | 'rerun_simulation'
export interface AgentBridge { call<T>(method: AgentMethod, params?: unknown): Promise<T> }
export function createAgentBridge(getWindow: () => { webContents: { send(channel: string, payload: unknown): void } } | null, onReply: (handler: (id: string, result: unknown, error?: string) => void) => void): AgentBridge
```
```ts
// src/renderer/agentRouter.ts
export interface AgentRequest { id: string; method: AgentMethod; params?: unknown }
export interface AgentRouterDeps {
  getActiveHandle: () => WorkspaceHandle | undefined
  onRequest: (listener: (req: AgentRequest) => void) => () => void
  reply: (id: string, result: unknown, error?: string) => void
}
export function createAgentRouter(deps: AgentRouterDeps): () => void
```

- [ ] **Step 1: Write the failing test for the renderer router**

```ts
// tests/agentRouter.test.ts
import { describe, expect, it, vi } from 'vitest'
import { createAgentRouter } from '../src/renderer/agentRouter'

describe('createAgentRouter', () => {
  it('dispatches a request to the active handle and replies with its result', () => {
    const handle = { agentGetProgram: () => ({ text: 'G0X0', machineId: 'm', controlId: 'c' }) } as any
    const reply = vi.fn()
    let listener: (req: any) => void = () => undefined
    createAgentRouter({ getActiveHandle: () => handle, onRequest: (l) => { listener = l; return () => undefined }, reply })
    listener({ id: '1', method: 'get_program' })
    expect(reply).toHaveBeenCalledWith('1', { text: 'G0X0', machineId: 'm', controlId: 'c' }, undefined)
  })

  it('replies with an error when there is no active document', () => {
    const reply = vi.fn()
    let listener: (req: any) => void = () => undefined
    createAgentRouter({ getActiveHandle: () => undefined, onRequest: (l) => { listener = l; return () => undefined }, reply })
    listener({ id: '2', method: 'get_program' })
    expect(reply).toHaveBeenCalledWith('2', undefined, 'no active document')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/agentRouter.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `createAgentRouter` in `src/renderer/agentRouter.ts`**

Keep a `method -> (handle, params) => unknown` dispatch map covering all six `AgentMethod` values against `WorkspaceHandle`'s agent methods from Task 2 (`apply_edit`/`rerun_simulation` return `undefined`/a promise respectively — `await` before replying). On each incoming request: if `getActiveHandle()` is undefined, `reply(req.id, undefined, 'no active document')`; otherwise run the matching handler in a `try`/`catch` and reply with `(req.id, result, undefined)` or `(req.id, undefined, String(error))`. Return the `onRequest` listener's unsubscribe function for cleanup.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/agentRouter.test.ts`
Expected: PASS

- [ ] **Step 5: Implement `createAgentBridge` in `src/main/mcp/bridge.ts`**

`call(method, params)` generates a correlation id (`crypto.randomUUID()`), sends `{ id, method, params }` via `getWindow()?.webContents.send(CHANNELS.agentRequest, payload)`, and returns a `Promise` that resolves/rejects when `onReply`'s handler is invoked with that same `id` (registered once in the constructor, matched by a pending-map keyed by `id`). No active window: reject immediately with `'no active window'`.

- [ ] **Step 6: Wire the channels through `src/preload/api.ts` and `src/renderer/App.tsx`**

Add `agentRequest` (main→renderer, `webContents.send`) and `agentReply` (renderer→main, `ipcMain.handle`) to `CHANNELS`, matching the existing map's shape. In `App.tsx`, call `createAgentRouter` once with `getActiveHandle: () => handles.current.get(activeId)`, `onRequest: api.onAgentRequest`, `reply: api.agentReply`.

- [ ] **Step 7: Run the full test suite**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add src/main/mcp/bridge.ts src/renderer/agentRouter.ts src/preload/api.ts src/renderer/App.tsx tests/agentRouter.test.ts
git commit -m "feat: add main-renderer correlation-id bridge for agent tool calls"
```

---

### Task 4: MCP tool handlers + server registration

**Files:**
- Create: `src/main/mcp/tools.ts`
- Create: `src/main/mcp/server.ts`
- Test: `tests/mcpTools.test.ts`

**Interfaces:**
- Consumes: `AgentBridge.call` and `AgentMethod` (Task 3); `DIAGNOSTIC_CODES`/`DiagnosticCode` from `@core`.
- Produces (consumed by Task 9 via the tool list, and by Task 5/11's wiring):
```ts
// src/main/mcp/tools.ts
export interface ToolDeps { call: AgentBridge['call'] }
export async function getProgram(deps: ToolDeps): Promise<AgentProgramSnapshot>
export async function getDiagnostics(deps: ToolDeps): Promise<AgentDiagnosticPayload[]>
export async function getCollisions(deps: ToolDeps): Promise<AgentCollisionPayload>
export async function explainDiagnostic(deps: ToolDeps, input: { code: string; line: number }): Promise<AgentDiagnosticPayload | null>
export async function applyEdit(deps: ToolDeps, input: { text: string }): Promise<void>
export async function rerunSimulation(deps: ToolDeps): Promise<AgentRerunResult>
export const toolSchemas: Record<AgentMethod, { description: string; inputSchema: unknown }> // JSON-schema-shaped, for Task 9's `tools` list
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/mcpTools.test.ts
import { describe, expect, it, vi } from 'vitest'
import { applyEdit, explainDiagnostic, getCollisions, getDiagnostics, getProgram, rerunSimulation } from '../src/main/mcp/tools'

describe('mcp tools', () => {
  it('getProgram forwards to the bridge', async () => {
    const call = vi.fn().mockResolvedValue({ text: 'G0X0', machineId: 'm', controlId: 'c' })
    expect(await getProgram({ call })).toEqual({ text: 'G0X0', machineId: 'm', controlId: 'c' })
    expect(call).toHaveBeenCalledWith('get_program', undefined)
  })

  it('getDiagnostics and getCollisions forward to the bridge', async () => {
    const call = vi.fn().mockResolvedValue([])
    await getDiagnostics({ call })
    expect(call).toHaveBeenCalledWith('get_diagnostics', undefined)
    await getCollisions({ call })
    expect(call).toHaveBeenCalledWith('get_collisions', undefined)
  })

  it('explainDiagnostic rejects an unknown diagnostic code without calling the bridge', async () => {
    const call = vi.fn()
    await expect(explainDiagnostic({ call }, { code: 'not-a-real-code', line: 1 })).rejects.toThrow()
    expect(call).not.toHaveBeenCalled()
  })

  it('applyEdit accepts an empty string and still forwards it', async () => {
    const call = vi.fn().mockResolvedValue(undefined)
    await applyEdit({ call }, { text: '' })
    expect(call).toHaveBeenCalledWith('apply_edit', { text: '' })
  })

  it('rerunSimulation forwards to the bridge and returns fresh counts', async () => {
    const call = vi.fn().mockResolvedValue({ diagnostics: [], collisions: { holder: [], fixture: [] } })
    expect(await rerunSimulation({ call })).toEqual({ diagnostics: [], collisions: { holder: [], fixture: [] } })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/mcpTools.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement the five pure forwarding tools and `explainDiagnostic`'s validation in `src/main/mcp/tools.ts`**

`getProgram`/`getDiagnostics`/`getCollisions`/`rerunSimulation` are one-liners: `deps.call('get_program')` etc. `applyEdit` is `deps.call('apply_edit', input)`. `explainDiagnostic` validates `input` with a Zod schema (`z.object({ code: z.enum(DIAGNOSTIC_CODES), line: z.number().int().positive() })`) before calling `deps.call('explain_diagnostic', parsed)` — a schema failure rejects before any IPC round trip, matching the test above. Define `toolSchemas` as a plain object describing each of the six tools' name/description/JSON-schema input shape, for Task 9 to pass to whichever provider's "tools" request field.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/mcpTools.test.ts`
Expected: PASS

- [ ] **Step 5: Confirm `@modelcontextprotocol/sdk`'s license before installing it**

Check the package's own `LICENSE`/`package.json` on its npm/GitHub page; confirm MIT (or another GPL-3.0-compatible license) before running `npm install @modelcontextprotocol/sdk`. If it is not compatible, stop and flag it — do not add an incompatible dependency.

- [ ] **Step 6: Implement `src/main/mcp/server.ts` (untested glue)**

Construct the SDK's Node server (stdio transport, per its own examples run inside a long-lived Electron main process), register each of the six tools from `tools.ts` using `toolSchemas` for their descriptions, with `start()`/`stop()` functions for Task 5 to call. This file has no unit test, matching the existing convention that Electron/SDK wiring (e.g. `main.ts`) is exercised manually, not unit-tested.

- [ ] **Step 7: Commit**

```bash
git add src/main/mcp/tools.ts src/main/mcp/server.ts tests/mcpTools.test.ts package.json package-lock.json
git commit -m "feat: add MCP tool handlers and server registration"
```

---

### Task 5: Help menu "Connect AI Agent" wiring

**Files:**
- Modify: `src/main/main.ts` (new Help-submenu item, `start()`/`stop()` of `server.ts`, broadcast connection state)
- Modify: `src/preload/api.ts` (add `startAgentServer`/`stopAgentServer` invoke channels and `onAgentServerStateChanged`)
- Modify: `src/renderer/components/HelpMenu.tsx` (new "Connect AI Agent" item + connected/disconnected label)
- Modify: `src/renderer/platform/types.ts` and `src/renderer/platform/electron.ts` (expose the agent server start/stop/state-change through `Platform`)

**Interfaces:**
- Consumes: `start()`/`stop()` from `src/main/mcp/server.ts` (Task 4).
- No new interfaces produced for later tasks — this is leaf UI/menu glue.

- [ ] **Step 1: Add the IPC channels in `src/preload/api.ts`**

Add `agentServerStart`/`agentServerStop` (renderer→main, `ipcMain.handle`) and `agentServerState` (main→renderer, `webContents.send`) to `CHANNELS`, following the file's existing naming and typing convention.

- [ ] **Step 2: Wire the native Help-menu item in `src/main/main.ts`**

Add "Connect AI Agent" to the Help submenu next to Tour/Shortcuts (`Menu.buildFromTemplate`); its click handler toggles `server.ts`'s `start()`/`stop()` against `BrowserWindow.getFocusedWindow()`, same fallback `openProgramFromMenu` already uses, and broadcasts the new state over `agentServerState`.

- [ ] **Step 3: Add the matching item to `HelpMenu.tsx`'s dropdown**

Mirror the native item: a button calling `platform.agent.start()`/`stop()` (added to `Platform` in Step 4), showing "Connected"/"Connect AI Agent" based on `platform.agent.onStateChanged`.

- [ ] **Step 4: Extend `Platform` and `electronPlatform`**

Add `agent: { start(): Promise<void>; stop(): Promise<void>; onStateChanged(listener: (connected: boolean) => void): () => void }` to `src/renderer/platform/types.ts`, and implement it in `electron.ts` by forwarding to `api.startAgentServer`/`api.stopAgentServer`/`api.onAgentServerStateChanged`.

- [ ] **Step 5: Manual verification**

Run: `npm run dev` (or the project's existing Electron dev script), open Help → "Connect AI Agent", confirm the menu label flips to "Connected" and back on click, with no console errors.

- [ ] **Step 6: Commit**

```bash
git add src/main/main.ts src/preload/api.ts src/renderer/components/HelpMenu.tsx src/renderer/platform/types.ts src/renderer/platform/electron.ts
git commit -m "feat: add Connect AI Agent menu item to start/stop the MCP server"
```

---

### Task 6: Agent settings storage

**Files:**
- Create: `src/main/agent/settings.ts`
- Modify: `src/preload/api.ts` (add `getAgentSettings`/`saveAgentSettings` channels)
- Modify: `src/main/main.ts` (`ipcMain.handle` wiring using the real `safeStorage` from `electron` and a JSON file under `app.getPath('userData')` for the non-secret fields)
- Test: `tests/agentSettings.test.ts`

**Interfaces:**
- Produces (consumed by Tasks 7, 8, 11):
```ts
// src/main/agent/settings.ts
export interface AgentSettings {
  provider: 'cloud' | 'local'
  cloud: { apiKeyEncrypted: string | null }
  local: { baseUrl: string; model: string }
}
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}
export function defaultAgentSettings(): AgentSettings
export function encryptApiKey(storage: SafeStorageLike, apiKey: string): string
export function decryptApiKey(storage: SafeStorageLike, encoded: string): string
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/agentSettings.test.ts
import { describe, expect, it } from 'vitest'
import { decryptApiKey, defaultAgentSettings, encryptApiKey, type SafeStorageLike } from '../src/main/agent/settings'

const fakeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(`enc:${plain}`),
  decryptString: (encrypted) => encrypted.toString().replace(/^enc:/, '')
}

describe('agent settings', () => {
  it('defaults to the local provider with no key needed', () => {
    expect(defaultAgentSettings()).toEqual({ provider: 'local', cloud: { apiKeyEncrypted: null }, local: { baseUrl: 'http://localhost:11434', model: '' } })
  })

  it('round-trips an API key through the encrypt/decrypt pair', () => {
    const encoded = encryptApiKey(fakeStorage, 'sk-test-123')
    expect(decryptApiKey(fakeStorage, encoded)).toBe('sk-test-123')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/agentSettings.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `settings.ts`**

`encryptApiKey` returns `storage.encryptString(apiKey).toString('base64')`; `decryptApiKey` returns `storage.decryptString(Buffer.from(encoded, 'base64'))`. `defaultAgentSettings` returns the literal object in the test.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/agentSettings.test.ts`
Expected: PASS

- [ ] **Step 5: Wire persistence through `main.ts` and `preload/api.ts`**

Add `getAgentSettings`/`saveAgentSettings` to `CHANNELS` and `CncApi`. In `main.ts`, `ipcMain.handle` for these reads/writes a JSON file (`agent-settings.json`) under `app.getPath('userData')`, calling `encryptApiKey`/`decryptApiKey` with the real `safeStorage` import from `electron` only around the `cloud.apiKeyEncrypted` field — the renderer never receives the plaintext key, only whether one is set.

- [ ] **Step 6: Commit**

```bash
git add src/main/agent/settings.ts src/preload/api.ts src/main/main.ts tests/agentSettings.test.ts
git commit -m "feat: add encrypted-at-rest agent settings storage"
```

---

### Task 7: Cloud provider client

**Files:**
- Create: `src/main/agent/cloudClient.ts`
- Test: `tests/cloudClient.test.ts`

**Interfaces:**
- Produces (consumed by Task 9):
```ts
// src/main/agent/cloudClient.ts
export interface AgentContentBlock { type: 'text'; text: string } | { type: 'image'; mimeType: string; dataBase64: string } | { type: 'tool_use'; id: string; name: string; input: unknown } | { type: 'tool_result'; toolUseId: string; result: unknown }
export interface AgentMessage { role: 'user' | 'assistant'; content: AgentContentBlock[] }
export interface AgentToolSchema { name: string; description: string; inputSchema: unknown }
export interface AgentResponse { content: AgentContentBlock[]; stopReason: 'end_turn' | 'tool_use' }
export class AgentProviderError extends Error {}
export interface CloudClientConfig { apiKey: string; model?: string }
export async function sendCloudMessage(config: CloudClientConfig, messages: AgentMessage[], tools: AgentToolSchema[], fetchImpl?: typeof fetch): Promise<AgentResponse>
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/cloudClient.test.ts
import { describe, expect, it, vi } from 'vitest'
import { AgentProviderError, sendCloudMessage } from '../src/main/agent/cloudClient'

describe('sendCloudMessage', () => {
  it('maps a successful Anthropic response to AgentResponse', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }) })
    const result = await sendCloudMessage({ apiKey: 'k' }, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], [], fetchImpl as any)
    expect(result).toEqual({ content: [{ type: 'text', text: 'hi' }], stopReason: 'end_turn' })
  })

  it('throws AgentProviderError on a non-ok response instead of hanging', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'invalid api key' })
    await expect(sendCloudMessage({ apiKey: 'bad' }, [], [], fetchImpl as any)).rejects.toThrow(AgentProviderError)
  })

  it('throws AgentProviderError when the network call itself rejects', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ENOTFOUND'))
    await expect(sendCloudMessage({ apiKey: 'k' }, [], [], fetchImpl as any)).rejects.toThrow(AgentProviderError)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/cloudClient.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `sendCloudMessage`**

`POST https://api.anthropic.com/v1/messages` with headers `x-api-key`, `anthropic-version`, `content-type: application/json`; body maps `messages`/`tools` to the Anthropic Messages API shape (image blocks become `{type: 'image', source: {type: 'base64', media_type, data}}`). Wrap the `fetchImpl` call in `try`/`catch`, and check `response.ok`, both raising `new AgentProviderError(...)` with the status/body or the caught error's message rather than letting either propagate raw or hang.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/cloudClient.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main/agent/cloudClient.ts tests/cloudClient.test.ts
git commit -m "feat: add Anthropic cloud provider client for the agent"
```

---

### Task 8: Local (Ollama) provider client

**Files:**
- Create: `src/main/agent/localClient.ts`
- Test: `tests/localClient.test.ts`

**Interfaces:**
- Consumes: `AgentMessage`, `AgentToolSchema`, `AgentResponse`, `AgentProviderError` (Task 7).
- Produces (consumed by Tasks 9, 10, 11):
```ts
// src/main/agent/localClient.ts
export interface LocalClientConfig { baseUrl: string; model: string }
export async function sendLocalMessage(config: LocalClientConfig, messages: AgentMessage[], tools: AgentToolSchema[], fetchImpl?: typeof fetch): Promise<AgentResponse>
export function isVisionModel(model: string): boolean
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/localClient.test.ts
import { describe, expect, it, vi } from 'vitest'
import { AgentProviderError } from '../src/main/agent/cloudClient'
import { isVisionModel, sendLocalMessage } from '../src/main/agent/localClient'

describe('isVisionModel', () => {
  it.each([['llava:13b', true], ['qwen2-vl', true], ['llama3', false], ['mistral', false]])('%s -> %s', (model, expected) => {
    expect(isVisionModel(model)).toBe(expected)
  })
})

describe('sendLocalMessage', () => {
  it('maps a successful Ollama /api/chat response to AgentResponse', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: { role: 'assistant', content: 'hi', tool_calls: [] } }) })
    const result = await sendLocalMessage({ baseUrl: 'http://localhost:11434', model: 'llama3' }, [], [], fetchImpl as any)
    expect(result).toEqual({ content: [{ type: 'text', text: 'hi' }], stopReason: 'end_turn' })
  })

  it('throws AgentProviderError when Ollama is unreachable', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))
    await expect(sendLocalMessage({ baseUrl: 'http://localhost:11434', model: 'llama3' }, [], [], fetchImpl as any)).rejects.toThrow(AgentProviderError)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/localClient.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `isVisionModel` and `sendLocalMessage`**

`isVisionModel` tests the model name against `/llava|vision|vl\b/i`. `sendLocalMessage` does `POST {baseUrl}/api/chat` with `{ model, messages: <mapped to Ollama's role/content/images shape>, tools: <mapped to Ollama's tool-calling shape>, stream: false }`, mapping a `tool_calls` entry to an `AgentContentBlock` of type `tool_use` and plain `content` text to a `text` block, with `stopReason` `'tool_use'` when `tool_calls.length > 0` else `'end_turn'`. Same `try`/`catch` + non-ok check as Task 7, raising `AgentProviderError`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/localClient.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main/agent/localClient.ts tests/localClient.test.ts
git commit -m "feat: add Ollama local provider client for the agent"
```

---

### Task 9: Provider-agnostic chat loop

**Files:**
- Create: `src/main/agent/chatLoop.ts`
- Test: `tests/chatLoop.test.ts`

**Interfaces:**
- Consumes: `AgentMessage`, `AgentToolSchema`, `AgentResponse` (Task 7); tool-dispatch functions from `src/main/mcp/tools.ts` (Task 4).
- Produces (consumed by Task 11):
```ts
// src/main/agent/chatLoop.ts
export class AgentToolLoopError extends Error {}
export interface ChatLoopDeps {
  send: (messages: AgentMessage[], tools: AgentToolSchema[]) => Promise<AgentResponse>
  runTool: (name: string, input: unknown) => Promise<unknown>
  maxToolCalls?: number
}
export interface ChatTurnResult { reply: string; toolCalls: Array<{ name: string; input: unknown; result: unknown }> }
export async function runChatTurn(deps: ChatLoopDeps, history: AgentMessage[], userText: string, tools: AgentToolSchema[]): Promise<ChatTurnResult>
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/chatLoop.test.ts
import { describe, expect, it, vi } from 'vitest'
import { AgentToolLoopError, runChatTurn } from '../src/main/agent/chatLoop'

describe('runChatTurn', () => {
  it('runs a tool call then returns the final text reply', async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ content: [{ type: 'tool_use', id: '1', name: 'get_program', input: {} }], stopReason: 'tool_use' })
      .mockResolvedValueOnce({ content: [{ type: 'text', text: 'done' }], stopReason: 'end_turn' })
    const runTool = vi.fn().mockResolvedValue({ text: 'G0X0' })
    const result = await runChatTurn({ send, runTool }, [], 'what does this do?', [])
    expect(result).toEqual({ reply: 'done', toolCalls: [{ name: 'get_program', input: {}, result: { text: 'G0X0' } }] })
  })

  it('stops after maxToolCalls instead of looping forever', async () => {
    const send = vi.fn().mockResolvedValue({ content: [{ type: 'tool_use', id: '1', name: 'get_program', input: {} }], stopReason: 'tool_use' })
    const runTool = vi.fn().mockResolvedValue({})
    await expect(runChatTurn({ send, runTool, maxToolCalls: 3 }, [], 'loop', [])).rejects.toThrow(AgentToolLoopError)
    expect(send).toHaveBeenCalledTimes(3)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/chatLoop.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `runChatTurn`**

Append `{role: 'user', content: [{type: 'text', text: userText}]}` to `history`. Loop up to `maxToolCalls` (default 8) times: call `deps.send(history, tools)`; if `stopReason !== 'tool_use'`, collect the text blocks into `reply` and return with the accumulated `toolCalls`; otherwise, for each `tool_use` block, `await deps.runTool(block.name, block.input)`, push both the assistant message (with the tool_use block) and a `tool_result` message onto `history`, and record `{name, input, result}`. If the loop exits by hitting `maxToolCalls` without a text reply, throw `new AgentToolLoopError('agent exceeded the maximum number of tool calls')`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/chatLoop.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main/agent/chatLoop.ts tests/chatLoop.test.ts
git commit -m "feat: add provider-agnostic tool-calling chat loop with a call cap"
```

---

### Task 10: `AgentChat` renderer panel

**Files:**
- Create: `src/renderer/components/AgentChat.tsx`
- Test: `tests/components/agentChat.test.tsx`

**Interfaces:**
- Produces (consumed by Task 11):
```tsx
// src/renderer/components/AgentChat.tsx
export interface AgentChatMessage { role: 'user' | 'assistant'; text: string; toolCalls?: Array<{ name: string; summary: string }> }
export interface AgentChatImage { dataUrl: string; mimeType: string }
export interface AgentChatProps {
  messages: AgentChatMessage[]
  busy: boolean
  error: string | null
  visionCapable: boolean
  onSend: (text: string, image?: AgentChatImage) => void
}
export function AgentChat(props: AgentChatProps): JSX.Element
```

- [ ] **Step 1: Write the failing test**

```tsx
// tests/components/agentChat.test.tsx
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChat } from '../../src/renderer/components/AgentChat'
import { renderApp } from './render'

afterEach(cleanup)

describe('AgentChat', () => {
  it('sends the typed text', () => {
    const onSend = vi.fn()
    renderApp(<AgentChat messages={[]} busy={false} error={null} visionCapable onSend={onSend} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'why does this alarm?' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    expect(onSend).toHaveBeenCalledWith('why does this alarm?', undefined)
  })

  it('disables the image attach button with an explanation when the model is not vision-capable', () => {
    renderApp(<AgentChat messages={[]} busy={false} error={null} visionCapable={false} onSend={() => undefined} />)
    const attach = screen.getByRole('button', { name: /attach/i })
    expect(attach.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(/vision/i)).toBeTruthy()
  })

  it('shows the error message when one is set', () => {
    renderApp(<AgentChat messages={[]} busy={false} error="agent unreachable" visionCapable onSend={() => undefined} />)
    expect(screen.getByText('agent unreachable')).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/components/agentChat.test.tsx`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `AgentChat.tsx`**

A `.block`-styled panel (matching `Messages.tsx`'s own classname, per the design doc): a scrollable message list, a text `<input>`/`<textarea>` + "Send" button calling `onSend(text, image)` and clearing the input, an image attach `<button>` that is `disabled` with a title/visible text mentioning "vision" when `!visionCapable`, and an error line rendered from `props.error` when non-null. When enabled, the attach button opens a hidden `<input type="file" accept="image/png,image/jpeg">`, reads the chosen file via `FileReader.readAsDataURL`, and holds the resulting `{dataUrl, mimeType}` as pending state attached to the next `onSend` call. No direct platform/IPC calls in this file — it only takes props and calls `onSend`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/components/agentChat.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/AgentChat.tsx tests/components/agentChat.test.tsx
git commit -m "feat: add AgentChat presentational panel with image attach"
```

---

### Task 11: Integration — settings dialog, agent composition, mounting

**Files:**
- Create: `src/main/agent/index.ts` (composes `settings.ts` + `cloudClient.ts`/`localClient.ts` + `chatLoop.ts` + the Task 4 tool functions bound to the Task 3 bridge, behind one `ipcMain.handle('agent.sendMessage', ...)`)
- Create: `src/renderer/components/AgentSettingsDialog.tsx` (provider choice, API key field, Ollama base URL/model field — reusing `Dialog.tsx`)
- Modify: `src/preload/api.ts` (add `sendAgentMessage` channel and its request/response types: chat text, optional image, and the mapped `AgentChatMessage[]`/error)
- Modify: `src/renderer/App.tsx` (mount `AgentChat` next to `Messages.tsx`; wire its `onSend` to `platform`'s new `sendAgentMessage`; mount `AgentSettingsDialog` behind a new `menu.settings` entry, alongside the existing language setting)
- Test: `tests/components/agentChatIntegration.test.tsx`

**Interfaces:**
- Consumes everything produced by Tasks 2–10.
- No new interface produced — this is the final composition task.

- [ ] **Step 1: Write the failing integration test**

```tsx
// tests/components/agentChatIntegration.test.tsx
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChat } from '../../src/renderer/components/AgentChat'
import { renderApp } from './render'

afterEach(cleanup)

describe('AgentChat wired to a fake sendAgentMessage', () => {
  it('appends the assistant reply once the fake send resolves', async () => {
    const sendAgentMessage = vi.fn().mockResolvedValue({ reply: 'the overtravel is on line 3', toolCalls: [] })
    function Harness() {
      const [messages, setMessages] = require('react').useState<any[]>([])
      return (
        <AgentChat
          messages={messages}
          busy={false}
          error={null}
          visionCapable
          onSend={async (text: string) => {
            setMessages((m: any[]) => [...m, { role: 'user', text }])
            const res = await sendAgentMessage(text)
            setMessages((m: any[]) => [...m, { role: 'assistant', text: res.reply }])
          }}
        />
      )
    }
    renderApp(<Harness />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'why does this alarm?' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('the overtravel is on line 3')).toBeTruthy())
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/components/agentChatIntegration.test.tsx`
Expected: FAIL — confirms the harness exercises a real gap before wiring (this pins the exact shape `App.tsx`'s real wiring must match: `onSend` appends the user message, awaits `sendAgentMessage`, appends the assistant reply).

- [ ] **Step 3: Implement `src/main/agent/index.ts`**

Reads `AgentSettings` (Task 6); if `provider === 'cloud'`, decrypts the key and builds a `send` closure around `sendCloudMessage` (Task 7); if `'local'`, builds one around `sendLocalMessage` (Task 8) — never both, no fallback. Builds `runTool` by matching a tool name to the Task 4 functions, each called with `{ call: createAgentBridge(...) }` (Task 3). Exposes `handleSendMessage(text, image?): Promise<ChatTurnResult>` calling `runChatLoop`'s `runChatTurn` (Task 9) with `toolSchemas` (Task 4) as the `tools` list, prepending an image content block to the user message when `image` is given and the active provider/model supports it (check `isVisionModel` for local; cloud always accepts images). Register `ipcMain.handle('agent.sendMessage', ...)` calling it.

- [ ] **Step 4: Run the integration test again against the real wiring**

Once `App.tsx` wires `AgentChat`'s `onSend` to `platform.sendAgentMessage` per Step 3's shape, run: `npx vitest run tests/components/agentChatIntegration.test.tsx`
Expected: PASS

- [ ] **Step 5: Implement `AgentSettingsDialog.tsx` and the `menu.settings` entry**

A `Dialog`-based form: a provider radio (`cloud`/`local`), a password-type API key field shown only for `cloud`, and base-URL/model text fields shown only for `local`; "Save" calls `platform.saveAgentSettings` (wired through `preload/api.ts`) and closes. Add a new entry next to the existing language option in `menu.settings` that opens this dialog.

- [ ] **Step 6: Mount `AgentChat` in `App.tsx`**

Render it docked next to `Messages.tsx` (reusing its `.block` container), passing `visionCapable` from the current settings' provider/model (`isVisionModel(settings.local.model)` for local, `true` for cloud) and wiring `busy`/`error` to local component state set around the `platform.sendAgentMessage` call.

- [ ] **Step 7: Run the full test suite**

Run: `npx vitest run`
Expected: PASS, no regressions.

- [ ] **Step 8: Manual verification**

Run: `npm run dev`. With a program loaded that has a diagnostic: open the AgentChat panel, ask about it, confirm a reply references the real diagnostic; configure the local/Ollama provider, confirm switching providers never sends the other provider's traffic (check via `read_network_requests`-style inspection or server logs); attach a photo with a non-vision local model selected and confirm the attach button is disabled with the explanatory message.

- [ ] **Step 9: Commit**

```bash
git add src/main/agent/index.ts src/renderer/components/AgentSettingsDialog.tsx src/preload/api.ts src/renderer/App.tsx tests/components/agentChatIntegration.test.tsx
git commit -m "feat: wire AgentChat, settings dialog, and provider selection end to end"
```

