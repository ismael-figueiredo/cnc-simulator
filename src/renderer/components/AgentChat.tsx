import { useRef, useState, type ChangeEvent } from 'react'

export interface AgentChatMessage {
  role: 'user' | 'assistant'
  text: string
  toolCalls?: Array<{ name: string; summary: string }>
}

export interface AgentChatImage {
  dataUrl: string
  mimeType: string
}

export interface AgentChatProps {
  messages: AgentChatMessage[]
  busy: boolean
  error: string | null
  visionCapable: boolean
  onSend: (text: string, image?: AgentChatImage) => void
}

/**
 * Chat panel for the AI debug agent: message list, text input and an optional image attachment.
 * Presentational only — no platform/IPC calls here, just props in and `onSend` out.
 */
export function AgentChat({ messages, busy, error, visionCapable, onSend }: AgentChatProps) {
  const [text, setText] = useState('')
  const [image, setImage] = useState<AgentChatImage | undefined>(undefined)
  const fileInput = useRef<HTMLInputElement>(null)

  function send() {
    if (!text.trim()) return
    onSend(text, image)
    setText('')
    setImage(undefined)
  }

  function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    // The `accept` attribute is advisory only (an "All Files" picker bypasses it): enforce the
    // v1 image/png|jpeg constraint here too, rather than trusting the browser to have filtered it.
    if (!/^image\/(png|jpeg)$/.test(file.type)) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setImage({ dataUrl: reader.result, mimeType: file.type })
    }
    reader.readAsDataURL(file)
  }

  return (
    <div className="block agent-chat">
      <h2>AI Debug Agent</h2>
      <div className="agent-messages">
        {messages.map((m, i) => (
          <p key={i} className={`msg ${m.role}`}>
            <b>{m.role === 'user' ? 'You' : 'Agent'}</b>
            <span>{m.text}</span>
            {m.toolCalls?.map((c, j) => (
              <span key={j} className="muted">
                {c.name}: {c.summary}
              </span>
            ))}
          </p>
        ))}
        {!messages.length && <p className="muted">Ask the agent about this program or machine.</p>}
      </div>
      {error && <p className="msg alarm">{error}</p>}
      {image && <p className="muted">Image attached.</p>}
      <div className="agent-input">
        <input
          type="file"
          accept="image/png,image/jpeg"
          ref={fileInput}
          hidden
          onChange={pickFile}
        />
        <button
          className="btn"
          disabled={!visionCapable}
          title={visionCapable ? 'Attach an image' : 'Attach image (needs a vision-capable model)'}
          onClick={() => fileInput.current?.click()}
        >
          Attach
        </button>
        <input
          type="text"
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') send()
          }}
        />
        <button className="btn primary" disabled={busy || !text.trim()} onClick={send}>
          Send
        </button>
      </div>
      {!visionCapable && <p className="muted">The local model is not vision-capable: image attachments are disabled.</p>}
    </div>
  )
}
