import { useEffect, useRef, useState } from 'react'
import { Dialog } from './Dialog'
import { useI18n } from '../i18n'
import { usePlatform } from '../platform'

// Inline (like AgentSettingsDialog's TEXT) rather than in the locale catalogs, which sit at the max-lines cap
const AGENT_SERVER_HINT = {
  en: 'An external MCP client must be set up to launch this app itself as its own child process over stdio; attaching to an app that is already running does not work.',
  'pt-BR': 'Um cliente MCP externo deve ser configurado para iniciar este app como seu próprio processo filho via stdio; conectar-se ao app já aberto não funciona.',
  es: 'Un cliente MCP externo debe configurarse para iniciar esta aplicación como su propio proceso hijo por stdio; conectarse a la aplicación ya abierta no funciona.'
}

interface Props {
  learn: boolean
  onLearn: (on: boolean) => void
  onTour: () => void
  onShortcuts: () => void
}

/** A small "?" in the corner: tour, learning mode and keyboard shortcuts. */
export function HelpMenu({ learn, onLearn, onTour, onShortcuts }: Props) {
  const { t, l } = useI18n()
  const platform = usePlatform()
  const [open, setOpen] = useState(false)
  const [agentConnected, setAgentConnected] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // A click anywhere else closes it
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [open])
  // Desktop only: the browser has no main process to host the MCP server (see Platform.agent).
  useEffect(() => {
    if (!platform.desktop) return
    return platform.agent.onStateChanged(setAgentConnected)
  }, [platform])
  const pick = (action: () => void) => () => {
    setOpen(false)
    action()
  }
  return (
    <div className="help-menu" ref={box}>
      <button className="help-icon" aria-haspopup="menu" aria-expanded={open} title={t('help.title')} aria-label={t('help.title')} onClick={() => setOpen(!open)}>
        ?
      </button>
      {open && (
        <div className="dropdown" role="menu">
          <button role="menuitem" onClick={pick(onTour)}>{t('tour.start')}</button>
          <button role="menuitemcheckbox" aria-checked={learn} onClick={pick(() => onLearn(!learn))}>
            {learn ? '✓ ' : ''}
            {t('help.learn')}
          </button>
          <button role="menuitem" onClick={pick(onShortcuts)}>{t('help.shortcuts')}</button>
          {platform.desktop && (
            // title: an external MCP client must launch this app itself over stdio; it cannot attach to this running app
            <button
              role="menuitem"
              title={l(AGENT_SERVER_HINT)}
              // A failed start/stop is shown the way App's saveAgentSettings shows its failure
              onClick={pick(() => void (agentConnected ? platform.agent.stop() : platform.agent.start()).catch((e: unknown) => window.alert(e instanceof Error ? e.message : String(e))))}
            >
              {agentConnected ? t('menu.agentConnected') : t('menu.connectAgent')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** Keyboard shortcuts, as a small dialog. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n()
  const platform = usePlatform()
  const mod = platform.os === 'darwin' ? '⌘' : 'Ctrl'
  const rows: [string, string][] = [
    [`${mod}+N`, t('action.newProgram')],
    [`${mod}+O`, t('action.open')],
    [`${mod}+S`, t('menu.save')],
    [`${mod}+Shift+S`, t('menu.saveAs')],
    [`${mod}+W`, t('menu.closeTab')],
    [t('keys.space'), 'CYCLE START / FEED HOLD'],
    ['Esc', 'RESET'],
    ['S', t('panel.singleBlock')],
    ['F', t('view.fitHint')],
    [`${mod}+F`, t('keys.find')]
  ]
  return (
    <Dialog
      title={t('help.shortcuts')}
      className="shortcuts"
      footer={
        <>
          <button className="btn primary" onClick={onClose}>{t('common.close')}</button>
        </>
      }
      onClose={onClose}
      closeOnBackdrop
    >
      <table className="table">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td><kbd>{k}</kbd></td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  )
}
