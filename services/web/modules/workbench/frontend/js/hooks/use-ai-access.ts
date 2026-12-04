import { useEffect, useState } from 'react'
import { getJSON } from '@/infrastructure/fetch-json'
import useInstanceFeatures from '@modules/instance-features/frontend/js/use-instance-features'

// Share the permission request across chat and compile-log components.
// noLlm: the user has AI, but no key of their own (no LLM quota); helpUrl is
// where they can get it. relogin: the user has no key now (none at their
// login, or the gateway refused it); a new login hands over a new one
type AiAccess = {
  chat: boolean
  errorAssistant: boolean
  noLlm: boolean
  relogin: boolean
  helpUrl: string | null
}
const none: AiAccess = { chat: false, errorAssistant: false, noLlm: false, relogin: false, helpUrl: null }
let access: Promise<AiAccess> | undefined
const listeners = new Set<() => void>()

function load(): Promise<AiAccess> {
  access ??= getJSON('/workbench/access')
    .then(
      (data: {
        allowed: boolean
        errorAssistant: boolean
        noLlm?: boolean
        relogin?: boolean
        helpUrl?: string | null
      }) => ({
        chat: data.allowed === true,
        errorAssistant: data.errorAssistant === true,
        noLlm: data.noLlm === true,
        relogin: data.relogin === true,
        helpUrl: typeof data.helpUrl === 'string' ? data.helpUrl : null,
      })
    )
    .catch(() => {
      access = undefined
      return none
    })
  return access
}

/** Asks the server again, e.g. after a chat failed because the gateway refused the key, so the panel shows the notice to log in again. */
export function recheckAiAccess() {
  access = undefined
  for (const listener of listeners) listener()
}

function useAccess(): AiAccess {
  const { ai } = useInstanceFeatures()
  const [value, setValue] = useState<AiAccess>(none)
  const [round, setRound] = useState(0)

  useEffect(() => {
    const listener = () => setRound(r => r + 1)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])

  useEffect(() => {
    if (!ai) return
    let active = true
    load().then(result => {
      if (active) setValue(result)
    })
    return () => {
      active = false
    }
  }, [ai, round])

  return ai ? value : none
}

export default function useAiAccess(feature: 'chat' | 'errorAssistant' = 'chat') {
  return useAccess()[feature]
}

/** Whether the user has no key of their own for the AI (no LLM quota), and where to get one, or must log in again for one. */
export function useAiNoLlm() {
  const { noLlm, relogin, helpUrl } = useAccess()
  return { noLlm, relogin, helpUrl }
}
