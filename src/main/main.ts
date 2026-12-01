import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell, type MenuItemConstructorOptions } from 'electron'
import { DEFAULT_LANGUAGE, LANGUAGES, isLanguage, translate, type Language, type MessageKey, type Params } from '../i18n'
import { CHANNELS, type AgentSettingsView, type MenuCommand, type OpenedFile, type SaveProjectRequest } from '../preload/api'
import appIcon from '../../build/icon.png?asset'
import { parseOpenedFile, parseSaveAgentSettingsRequest, parseSaveProjectRequest, parseSendAgentMessageRequest } from './ipcInput'
import { deleteLibrary, listLibraries, saveLibrary } from './libraries'
import { addRecent, hasRecent, listRecent, loadRecent, removeRecent } from './recent'
import { ISSUES_URL, reportProblem } from './report'
import { createTrustedPaths } from './trustedPaths'
import { checkForUpdates, setupUpdates } from './updater'
import { createAgentBridge } from './mcp/bridge'
import { start as startAgentServer, stop as stopAgentServer } from './mcp/server'
import { defaultAgentSettings, encryptApiKey, type AgentSettings } from './agent/settings'
import { createAgentChat, toChatReply } from './agent/index'
import { isVisionModel } from './agent/localClient'

const PROJECT_EXTENSION = 'cncsim'
const PROGRAM_EXTENSIONS = ['nc', 'tap', 'ngc', 'cnc', 'min', 'txt', 'iso', 'mpf', 'eia', 'ptp']
const isMac = process.platform === 'darwin'

// The renderer owns the language choice and reports it on start and on every change.
let language: Language = DEFAULT_LANGUAGE
/** The window reports unsaved program changes, so closing it can ask first. */
let dirty = false
/** Whether the MCP server (Help > Start Agent Server) is currently running. */
let agentConnected = false
const trusted = createTrustedPaths(hasRecent)

const t = (key: MessageKey, params?: Params) => translate(language, key, params)

// The bridge forwards MCP tool calls to the active tab and back; the renderer answers over
// CHANNELS.agentReply, correlated by id (see src/main/mcp/bridge.ts). An external MCP agent is
// likely calling tools while the simulator window isn't OS-focused, so fall back like
// openProgramFromMenu/setAgentConnected do rather than rejecting every call with "no active window".
const agentBridge = createAgentBridge(
  () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null,
  (handler) =>
    ipcMain.handle(CHANNELS.agentReply, (_e, id: unknown, result: unknown, error: unknown) => {
      if (typeof id !== 'string') return
      handler(id, result, typeof error === 'string' ? error : undefined)
    })
)

/** Guards setAgentConnected against overlapping calls (e.g. a double click before start()/stop() resolves). */
let agentPending = false

// Agent settings (provider choice, API key, local endpoint), kept in the user data folder (survives
// updates). The API key is encrypted at rest via safeStorage and never leaves the main process: the
// renderer only ever sees whether one is set (AgentSettingsView), never the ciphertext or plaintext.
const agentSettingsPath = () => join(app.getPath('userData'), 'agent-settings.json')

async function loadAgentSettings(): Promise<AgentSettings> {
  const defaults = defaultAgentSettings()
  try {
    const data = JSON.parse(await readFile(agentSettingsPath(), 'utf8')) as Partial<AgentSettings>
    return {
      provider: data.provider === 'cloud' ? 'cloud' : 'local',
      cloud: { apiKeyEncrypted: typeof data.cloud?.apiKeyEncrypted === 'string' ? data.cloud.apiKeyEncrypted : null },
      local: {
        baseUrl: typeof data.local?.baseUrl === 'string' ? data.local.baseUrl : defaults.local.baseUrl,
        model: typeof data.local?.model === 'string' ? data.local.model : defaults.local.model
      }
    }
  } catch {
    return defaults // first run or unreadable file
  }
}

const saveAgentSettingsFile = (settings: AgentSettings) => writeFile(agentSettingsPath(), JSON.stringify(settings, null, 2))

const toAgentSettingsView = (settings: AgentSettings): AgentSettingsView => ({
  provider: settings.provider,
  hasApiKey: settings.cloud.apiKeyEncrypted !== null,
  local: settings.local,
  visionCapable: settings.provider === 'cloud' || isVisionModel(settings.local.model)
})

// The built-in chat panel: the same tools as the MCP server, over the same (only) agent bridge.
const agentChat = createAgentChat({ call: agentBridge.call, loadSettings: loadAgentSettings, safeStorage })

/** Starts or stops the MCP server and tells every window about the new state. */
async function setAgentConnected(win: BrowserWindow | undefined, connected: boolean): Promise<void> {
  if (connected === agentConnected || agentPending) return
  agentPending = true
  try {
    if (connected) await startAgentServer({ call: agentBridge.call })
    else await stopAgentServer()
    agentConnected = connected
  } catch (error) {
    // Logged here; rethrown so the caller (menu click, or the renderer via IPC) shows it to the user
    console.error(`agent server ${connected ? 'start' : 'stop'} failed:`, error)
    throw error
  } finally {
    agentPending = false
  }
  buildMenu()
  const target = win ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  target?.webContents.send(CHANNELS.agentServerState, agentConnected)
}

// Built-in role menus (fileMenu, viewMenu…) always show Electron's English labels,
// so every item is listed here with a role for the behavior and a translated label.
function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: t('menu.file'),
      submenu: [
        { label: t('menu.newProgram'), accelerator: 'CmdOrCtrl+N', click: (_item, win) => sendCommand(win, 'new') },
        {
          label: t('menu.openProgram'),
          accelerator: 'CmdOrCtrl+O',
          click: (_item, win) => void openProgramFromMenu(win instanceof BrowserWindow ? win : undefined)
        },
        {
          label: t('menu.openRecent'),
          submenu: recentMenu()
        },
        { label: t('menu.examples'), click: (_item, win) => sendCommand(win, 'start:examples') },
        { label: t('menu.exercises'), click: (_item, win) => sendCommand(win, 'start:exercises') },
        { type: 'separator' },
        { label: t('menu.save'), accelerator: 'CmdOrCtrl+S', click: (_item, win) => sendCommand(win, 'save') },
        { label: t('menu.saveAs'), accelerator: 'CmdOrCtrl+Shift+S', click: (_item, win) => sendCommand(win, 'saveAs') },
        { label: t('menu.saveProject'), accelerator: 'CmdOrCtrl+Alt+S', click: (_item, win) => sendCommand(win, 'saveProject') },
        { type: 'separator' },
        { label: t('menu.closeTab'), accelerator: 'CmdOrCtrl+W', click: (_item, win) => sendCommand(win, 'closeTab') },
        {
          label: t('menu.home'),
          accelerator: 'CmdOrCtrl+Shift+H',
          click: (_item, win) => {
            if (win instanceof BrowserWindow) win.webContents.send(CHANNELS.showStart)
          }
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: t('menu.closeWindow'), accelerator: 'CmdOrCtrl+Shift+W' } : { role: 'quit', label: t('menu.quit') }
      ]
    },
    {
      label: t('menu.view'),
      submenu: [
        { label: t('layout.machine'), accelerator: 'CmdOrCtrl+1', click: (_item, win) => sendCommand(win, 'layout:machine') },
        { label: t('layout.model'), accelerator: 'CmdOrCtrl+2', click: (_item, win) => sendCommand(win, 'layout:model') },
        {
          label: t('menu.views'),
          submenu: [
            // No accelerator: on macOS a one-key menu shortcut would take the F key away from the program editor
            { label: `${t('view.fit')}  (F)`, click: (_item, win) => sendCommand(win, 'view:fit') },
            { type: 'separator' },
            { label: t('menu.viewIso'), click: (_item, win) => sendCommand(win, 'view:iso') },
            { label: t('menu.viewTop'), click: (_item, win) => sendCommand(win, 'view:top') },
            { label: t('menu.viewFront'), click: (_item, win) => sendCommand(win, 'view:front') },
            { label: t('menu.viewSide'), click: (_item, win) => sendCommand(win, 'view:side') }
          ]
        },
        { label: t('menu.learn'), click: (_item, win) => sendCommand(win, 'learn') },
        { type: 'separator' },
        { role: 'reload', label: t('menu.reload') },
        { role: 'forceReload', label: t('menu.forceReload') },
        { role: 'toggleDevTools', label: t('menu.toggleDevTools') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('menu.resetZoom') },
        { role: 'zoomIn', label: t('menu.zoomIn') },
        { role: 'zoomOut', label: t('menu.zoomOut') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.toggleFullscreen') }
      ]
    },
    {
      label: t('menu.window'),
      submenu: [
        { role: 'minimize', label: t('menu.minimize') },
        ...(isMac ? [{ role: 'zoom' as const, label: t('menu.zoom') }] : []),
        { role: 'close', label: t('menu.closeWindow'), accelerator: 'CmdOrCtrl+Shift+W' }
      ]
    },
    {
      label: t('menu.settings'),
      submenu: [
        {
          label: t('menu.language'),
          // Each language is listed in its own name, so it can be found from any UI language.
          submenu: LANGUAGES.map((l) => ({
            label: l.label,
            type: 'radio' as const,
            checked: l.code === language,
            click: () => applyLanguage(l.code)
          }))
        },
        { label: t('menu.agentSettings'), click: (_item, win) => sendCommand(win, 'agentSettings') }
      ]
    },
    {
      role: 'help',
      label: t('menu.help'),
      submenu: [
        { label: t('menu.tour'), click: (_item, win) => sendCommand(win, 'tour') },
        { label: t('menu.shortcuts'), click: (_item, win) => sendCommand(win, 'shortcuts') },
        { type: 'separator' },
        { label: t('menu.agentChat'), click: (_item, win) => sendCommand(win, 'agentChat') },
        // Starts an MCP server on this app's own stdin/stdout: an external MCP client must be set up to
        // launch this app itself as its child process over stdio. Attaching a client to an app that is
        // already running does not work with this transport, so the label never says "connected".
        {
          label: agentConnected ? t('menu.agentConnected') : t('menu.connectAgent'),
          click: (item, win) => {
            // setAgentConnected already logs the failure; tell the user too, titled with the item clicked
            setAgentConnected(win instanceof BrowserWindow ? win : undefined, !agentConnected).catch((error: unknown) => {
              dialog.showErrorBox(item.label, error instanceof Error ? error.message : String(error))
            })
          }
        },
        { type: 'separator' },
        {
          label: t('menu.reportProblem'),
          click: (_item, win) => void reportProblem(win instanceof BrowserWindow ? win : undefined, t)
        },
        { label: t('menu.knownIssues'), click: () => void shell.openExternal(ISSUES_URL) },
        { type: 'separator' },
        { label: t('menu.checkUpdates'), click: () => void checkForUpdates(true) }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function sendCommand(win: Electron.BaseWindow | undefined, command: MenuCommand): void {
  if (win instanceof BrowserWindow) win.webContents.send(CHANNELS.menuCommand, command)
}

async function saveProgram(win: BrowserWindow | undefined, file: OpenedFile, saveAs: boolean): Promise<OpenedFile | null> {
  let path = file.path
  if (saveAs || !trusted.has(path) || !existsSync(dirname(path))) {
    const opts = {
      title: t('dialog.saveProgram'),
      defaultPath: isAbsolute(path) ? path : join(app.getPath('documents'), file.name),
      filters: [
        { name: t('dialog.filterCnc'), extensions: PROGRAM_EXTENSIONS },
        { name: t('dialog.filterAll'), extensions: ['*'] }
      ]
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    path = r.filePath
  }
  // Same encoding as reading, so accents in old comments survive a round trip
  await writeFile(path, file.text, 'latin1')
  trusted.grant(path)
  addRecent(path)
  recentChanged()
  return { name: basename(path), path, text: file.text }
}

function recentMenu(): MenuItemConstructorOptions[] {
  const items = listRecent()
  if (!items.length) return [{ label: t('menu.noRecent'), enabled: false }]
  return [
    ...items.map((i) => ({
      label: i.name,
      sublabel: i.path,
      enabled: !i.missing,
      click: (_item: Electron.MenuItem, win: Electron.BaseWindow | undefined) => {
        void readProgram(i.path).then((file) => {
          if (file && win instanceof BrowserWindow) win.webContents.send(CHANNELS.fileOpened, file)
        })
      }
    })),
    { type: 'separator' },
    { label: t('menu.clearRecent'), click: () => clearRecent() }
  ]
}

/** Recent list changed: rebuild the menu and refresh the start screen. */
function recentChanged(): void {
  buildMenu()
  const items = listRecent()
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(CHANNELS.recentChanged, items)
}

function clearRecent(): void {
  for (const i of listRecent()) removeRecent(i.path)
  app.clearRecentDocuments()
  recentChanged()
}

/**
 * Reads a program (or a project and its program) from disk and records it as recent; null if it is gone.
 * Only for paths the user chose (dialog, recent list): they become trusted for saving.
 */
async function readProgram(path: string): Promise<OpenedFile | null> {
  if (!existsSync(path)) {
    recentChanged()
    return null
  }
  trusted.grant(path)
  addRecent(path)
  recentChanged()
  // CNC programs are usually ASCII; latin1 keeps accents in old comments.
  if (extname(path).toLowerCase() !== `.${PROJECT_EXTENSION}`) return { name: basename(path), path, text: await readFile(path, 'latin1') }

  // Project: the renderer validates it; here only its program path is needed
  const projectText = await readFile(path, 'utf8')
  let program = ''
  try {
    const p = (JSON.parse(projectText) as { program?: unknown }).program
    if (typeof p === 'string') program = resolve(dirname(path), p)
  } catch {
    // invalid JSON: reported by the renderer's validation
  }
  const found = program !== '' && existsSync(program)
  if (found) trusted.grant(program)
  return {
    name: program ? basename(program) : basename(path),
    path: program,
    text: found ? await readFile(program, 'latin1') : '',
    project: { path, text: projectText, programMissing: !found }
  }
}

async function saveProject(win: BrowserWindow | undefined, req: SaveProjectRequest, saveAs: boolean): Promise<string | null> {
  let path = req.projectPath
  if (saveAs || !trusted.has(path)) {
    const opts = {
      title: t('dialog.saveProject'),
      defaultPath: join(dirname(req.programPath), `${basename(req.programPath, extname(req.programPath))}.${PROJECT_EXTENSION}`),
      filters: [{ name: t('dialog.filterProject'), extensions: [PROJECT_EXTENSION] }]
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    path = r.filePath
  }
  // Relative with "/" so the project keeps working when the folder moves or opens on another OS
  const program = relative(dirname(path), req.programPath).split(sep).join('/')
  await writeFile(path, `${JSON.stringify({ ...req.project, program }, null, 2)}\n`, 'utf8')
  trusted.grant(path)
  addRecent(path)
  recentChanged()
  return path
}

/** Language picked in the native menu: rebuild the menu and tell every window. */
function applyLanguage(lang: Language): void {
  if (lang === language) return
  language = lang
  buildMenu()
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(CHANNELS.languageChanged, lang)
}

async function chooseProgram(win: BrowserWindow | undefined): Promise<OpenedFile | null> {
  const opts = {
    title: t('dialog.openProgram'),
    properties: ['openFile'] as Array<'openFile'>,
    filters: [
      { name: t('dialog.filterCncOrProject'), extensions: [...PROGRAM_EXTENSIONS, PROJECT_EXTENSION] },
      { name: t('dialog.filterCnc'), extensions: PROGRAM_EXTENSIONS },
      { name: t('dialog.filterProject'), extensions: [PROJECT_EXTENSION] },
      { name: t('dialog.filterAll'), extensions: ['*'] }
    ]
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  const path = r.filePaths[0]
  if (r.canceled || !path) return null
  return readProgram(path)
}

async function openProgramFromMenu(win: BrowserWindow | undefined): Promise<void> {
  const target = win ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const file = await chooseProgram(target)
  if (file && target) target.webContents.send(CHANNELS.fileOpened, file)
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    title: t('app.name'),
    backgroundColor: '#101417',
    // Packaged builds take the icon from the installer; this covers dev mode and the Linux window
    icon: appIcon,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      sandbox: true
    }
  })
  // The window never opens other windows or leaves the app's page: web links go to the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const page = (u: string) => u.split('#')[0]
    if (page(url) !== page(win.webContents.getURL())) e.preventDefault()
  })
  win.once('ready-to-show', () => win.show())
  win.on('close', (e) => {
    if (!dirty) return
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: t('dialog.unsavedClose'),
      buttons: [t('dialog.discard'), t('common.cancel')],
      defaultId: 1,
      cancelId: 1
    })
    if (choice === 0) dirty = false
    else e.preventDefault()
  })

  // electron-vite sets ELECTRON_RENDERER_URL in dev mode (Vite server with hot reload).
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

ipcMain.handle(CHANNELS.setLanguage, (_e, lang: unknown) => {
  if (!isLanguage(lang) || lang === language) return
  language = lang
  buildMenu()
})

ipcMain.handle(CHANNELS.openFile, (e) => chooseProgram(BrowserWindow.fromWebContents(e.sender) ?? undefined))
ipcMain.handle(CHANNELS.saveFile, (e, value: unknown, saveAs: unknown) => {
  const file = parseOpenedFile(value)
  return file ? saveProgram(BrowserWindow.fromWebContents(e.sender) ?? undefined, file, saveAs === true) : null
})
ipcMain.handle(CHANNELS.saveProject, (e, value: unknown, saveAs: unknown) => {
  const req = parseSaveProjectRequest(value)
  return req ? saveProject(BrowserWindow.fromWebContents(e.sender) ?? undefined, req, saveAs === true) : null
})
ipcMain.handle(CHANNELS.listLibraries, () => listLibraries())
ipcMain.handle(CHANNELS.saveLibrary, (_e, id: unknown, json: unknown) => {
  if (typeof id === 'string' && typeof json === 'string') return saveLibrary(id, json)
})
ipcMain.handle(CHANNELS.deleteLibrary, (_e, id: unknown) => {
  if (typeof id === 'string') return deleteLibrary(id)
})
ipcMain.handle(CHANNELS.setDirty, (_e, value: unknown) => {
  dirty = value === true
})
ipcMain.handle(CHANNELS.listRecent, () => listRecent())
// Only files on the recent list: any other path would let the window read the whole disk
ipcMain.handle(CHANNELS.openRecent, (_e, path: unknown) => (typeof path === 'string' && hasRecent(path) ? readProgram(path) : null))
ipcMain.handle(CHANNELS.removeRecent, (_e, path: unknown) => {
  if (typeof path === 'string') removeRecent(path)
  recentChanged()
  return listRecent()
})
ipcMain.handle(CHANNELS.agentServerStart, (e) => setAgentConnected(BrowserWindow.fromWebContents(e.sender) ?? undefined, true))
ipcMain.handle(CHANNELS.agentServerStop, (e) => setAgentConnected(BrowserWindow.fromWebContents(e.sender) ?? undefined, false))
ipcMain.handle(CHANNELS.getAgentSettings, async () => toAgentSettingsView(await loadAgentSettings()))
ipcMain.handle(CHANNELS.saveAgentSettings, async (_e, value: unknown) => {
  const req = parseSaveAgentSettingsRequest(value)
  if (!req) return
  const current = await loadAgentSettings()
  const next: AgentSettings = {
    provider: req.provider,
    cloud: { apiKeyEncrypted: req.apiKey !== undefined ? encryptApiKey(safeStorage, req.apiKey) : current.cloud.apiKeyEncrypted },
    local: req.local
  }
  await saveAgentSettingsFile(next)
})
ipcMain.handle(CHANNELS.sendAgentMessage, async (_e, value: unknown) => {
  const req = parseSendAgentMessageRequest(value)
  if (!req) throw new Error('invalid chat message')
  return toChatReply(await agentChat.handleSendMessage(req.text, req.image))
})

void app.whenReady().then(async () => {
  await loadRecent()
  buildMenu()
  if (isMac) app.dock?.setIcon(appIcon)
  createWindow()
  setupUpdates(t)
  void checkForUpdates(false)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (!isMac) app.quit()
})
