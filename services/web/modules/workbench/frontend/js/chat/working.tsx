/**
 * A line that shows the assistant is at work while nothing of its reply is to be seen yet: right after sending, and between the steps of a reply when the model works on the next one. Slow models take many seconds before their first word or tool call.
 */
import { useEffect, useState } from 'react'
import type { ChatStatus, UIMessage } from 'ai'
import { faint } from './themed'

// After this long the line says that some models take a while
const PATIENCE_SECONDS = 20

const isToolPart = (part: any) => part.type === 'dynamic-tool' || part.type.startsWith('tool-')

/** Whether the reply is under way without anything in the current step that shows it: no text, reasoning or tool call yet, or only the results of the step before. */
export function waitingForReply(messages: UIMessage[], status: ChatStatus) {
  if (status === 'submitted') return true
  if (status !== 'streaming') return false
  const last = messages.at(-1)
  if (last?.role !== 'assistant') return true
  const stepStart = last.parts.findLastIndex(part => part.type === 'step-start')
  const shown = last.parts
    .slice(stepStart + 1)
    .filter((part: any) =>
      part.type === 'text' ? part.text.trim() !== '' : part.type === 'reasoning' || isToolPart(part)
    )
  const latest: any = shown.at(-1)
  // A finished call means the model is at work on what comes next
  return !latest || (isToolPart(latest) && latest.state.startsWith('output-'))
}

export default function Working() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const startedAt = Date.now()
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return (
    // The hint goes below when the panel is narrow
    <div
      className="d-flex flex-wrap align-items-center"
      style={{ ...faint, fontSize: 'var(--font-size-01)', columnGap: '0.25rem' }}
    >
      <span className="spinner-border spinner-border-sm" role="status" aria-label="Working" />
      <span>{seconds ? `Working… ${seconds} s` : 'Working…'}</span>
      {seconds >= PATIENCE_SECONDS && <span>Some models take a while before they answer.</span>}
    </div>
  )
}
