import { useState } from 'react'
import { useI18n } from '../i18n'
import { usePlatform } from '../platform'
import { AgentChat, type AgentChatImage, type AgentChatMessage } from './AgentChat'

/** Electron wraps a handler's error as "Error invoking remote method '…': Error: <message>". */
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '')

/** The AI debug chat, docked over the window's corner: chat state plus the send to the main process. */
export function AgentChatDock({ visionCapable, onClose }: { visionCapable: boolean; onClose: () => void }) {
  const { t } = useI18n()
  const platform = usePlatform()
  const [messages, setMessages] = useState<AgentChatMessage[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send(text: string, image?: AgentChatImage) {
    setMessages((m) => [...m, { role: 'user', text }])
    setBusy(true)
    setError(null)
    try {
      const res = await platform.agent.send(image ? { text, image: { dataBase64: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1), mimeType: image.mimeType } } : { text })
      setMessages((m) => [...m, { role: 'assistant', text: res.reply, toolCalls: res.toolCalls }])
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="agent-dock">
      <button className="tab-close agent-dock-close" title={t('common.close')} aria-label={t('common.close')} onClick={onClose}>×</button>
      <AgentChat messages={messages} busy={busy} error={error} visionCapable={visionCapable} onSend={(text, image) => void send(text, image)} />
    </aside>
  )
}
