// Main-process side of the agent-request bridge: calls one of the six agent methods on whichever
// tab is active in the renderer, over a main->renderer push (webContents.send) correlated back to
// a reply (ipcMain.handle) by a per-call id. See src/renderer/agentRouter.ts for the renderer side.
import { randomUUID } from 'node:crypto'
import { CHANNELS, type AgentMethod } from '../../preload/api'

export type { AgentMethod }

export interface AgentBridge {
  call: <T>(method: AgentMethod, params?: unknown) => Promise<T>
}

/** The slice of BrowserWindow this needs; kept narrow so this file has no Electron import to mock. */
interface WindowLike {
  webContents: { send: (channel: string, payload: unknown) => void }
}

/**
 * `getWindow` returns the window to send requests to (null if there is none to answer them).
 * `onReply` is called once, here, with the handler the caller must invoke (e.g. from its own
 * `ipcMain.handle(CHANNELS.agentReply, ...)`) whenever the renderer answers a request by id.
 */
/** Same-process IPC round trip (plus at most one simulation run), not a network call: 30s is generous. */
export const AGENT_REQUEST_TIMEOUT_MS = 30_000

export function createAgentBridge(
  getWindow: () => WindowLike | null,
  onReply: (handler: (id: string, result: unknown, error?: string) => void) => void,
  timeoutMs = AGENT_REQUEST_TIMEOUT_MS
): AgentBridge {
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  onReply((id, result, error) => {
    const entry = pending.get(id)
    if (!entry) return // late or unknown reply (e.g. after a timeout): nothing to resolve
    pending.delete(id)
    clearTimeout(entry.timer)
    if (error !== undefined) entry.reject(new Error(error))
    else entry.resolve(result)
  })

  return {
    call<T>(method: AgentMethod, params?: unknown): Promise<T> {
      const win = getWindow()
      if (!win) return Promise.reject(new Error('no active window'))
      const id = randomUUID()
      return new Promise<T>((resolve, reject) => {
        // The renderer may never answer (window closed mid-call, a superseded simulation run): give up after timeoutMs
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error('agent request timed out'))
        }, timeoutMs)
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
        win.webContents.send(CHANNELS.agentRequest, { id, method, params })
      })
    }
  }
}
