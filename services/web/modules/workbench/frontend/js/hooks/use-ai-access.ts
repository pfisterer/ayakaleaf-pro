import { useEffect, useState } from 'react'
import { getJSON } from '@/infrastructure/fetch-json'
import useInstanceFeatures from '@modules/instance-features/frontend/js/use-instance-features'

// Share the permission request across chat and compile-log components.
// noLlm: the user has AI, but no key of their own (no LLM quota); helpUrl is
// where they can get it
type AiAccess = {
  chat: boolean
  errorAssistant: boolean
  noLlm: boolean
  helpUrl: string | null
}
const none: AiAccess = { chat: false, errorAssistant: false, noLlm: false, helpUrl: null }
let access: Promise<AiAccess> | undefined

function useAccess(): AiAccess {
  const { ai } = useInstanceFeatures()
  const [value, setValue] = useState<AiAccess>(none)

  useEffect(() => {
    if (!ai) return
    let active = true
    access ??= getJSON('/workbench/access')
      .then(
        (data: {
          allowed: boolean
          errorAssistant: boolean
          noLlm?: boolean
          helpUrl?: string | null
        }) => ({
          chat: data.allowed === true,
          errorAssistant: data.errorAssistant === true,
          noLlm: data.noLlm === true,
          helpUrl: typeof data.helpUrl === 'string' ? data.helpUrl : null,
        })
      )
      .catch(() => {
        access = undefined
        return none
      })
    access.then(result => {
      if (active) setValue(result)
    })
    return () => {
      active = false
    }
  }, [ai])

  return ai ? value : none
}

export default function useAiAccess(feature: 'chat' | 'errorAssistant' = 'chat') {
  return useAccess()[feature]
}

/** Whether the user has no key of their own for the AI (no LLM quota), and where to get one. */
export function useAiNoLlm() {
  const { noLlm, helpUrl } = useAccess()
  return { noLlm, helpUrl }
}
