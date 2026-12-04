/**
 * Notices shown in the chat: errors, the quota running out, AI being turned
 * off for this project, a user without LLM quota of their own, and one who has
 * to log in again for their key.
 */
import { useTranslation } from 'react-i18next'
import OLNotification from '@/shared/components/notification'
import { formatSecondsToHoursAndMinutes } from '@/shared/utils/time'
import getMeta from '@/utils/meta'

export function ChatNotice({
  type,
  title,
  text,
}: {
  type: 'error' | 'info' | 'warning'
  title?: string
  text?: string
}) {
  return (
    <OLNotification
      type={type}
      title={title}
      content={text}
      className="my-2"
      isDismissible={type === 'error'}
    />
  )
}

/** The generic error, with the text the core uses for chats. */
export function ChatFailedNotice() {
  const { t } = useTranslation()
  return (
    <ChatNotice
      type="error"
      title={t('somethings_gone_wrong')}
      text={t('weve_hit_a_problem_try_starting_a_new_chat')}
    />
  )
}

export function QuotaNotice({ resetsAt }: { resetsAt: Date }) {
  const { t } = useTranslation()
  const seconds = Math.max(0, (resetsAt.getTime() - Date.now()) / 1000)
  return (
    <ChatNotice
      type="info"
      title={t('usage_limit_reached')}
      text={t(
        'youve_reached_the_fair_usage_limit_on_your_plan_you_can_start_chatting_again_in_time',
        { time: formatSecondsToHoursAndMinutes(t, seconds) }
      )}
    />
  )
}

export function AiOffNotice() {
  const { t } = useTranslation()
  return (
    <ChatNotice
      type="info"
      title={t('ai_assistant_disabled')}
      text={t('ai_features_unavailable_on_this_project')}
    />
  )
}

/**
 * The user has no key for the AI gateway: their LLM quota does not cover the
 * assistant. In German for a German interface, else in English.
 */
export function NoLlmNotice({ helpUrl }: { helpUrl: string | null }) {
  const german = (getMeta('ol-i18n') as { currentLangCode?: string } | undefined)?.currentLangCode === 'de'
  const text = german
    ? {
        title: 'Kein LLM-Kontingent',
        body: 'Dein LLM-Kontingent deckt den KI-Assistenten nicht ab.',
        more: 'LLM-Tokens bekommst du hier:',
      }
    : {
        title: 'No LLM quota',
        body: 'Your LLM quota does not cover the AI assistant.',
        more: 'You can get LLM tokens here:',
      }
  return (
    <OLNotification
      type="info"
      title={text.title}
      content={
        <>
          {text.body}
          {helpUrl && (
            <>
              {' '}
              {text.more}{' '}
              <a href={helpUrl} target="_blank" rel="noopener noreferrer">
                {helpUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}
              </a>
            </>
          )}
        </>
      }
      className="my-2"
    />
  )
}

/**
 * The user has no key for the AI gateway now: none came with their login, or
 * the gateway refused it. Logging in again hands over a new one. In German for
 * a German interface, else in English.
 */
export function ReloginNotice() {
  const german = (getMeta('ol-i18n') as { currentLangCode?: string } | undefined)?.currentLangCode === 'de'
  const text = german
    ? {
        title: 'Bitte erneut anmelden',
        body: 'Für den KI-Assistenten fehlt gerade dein Schlüssel. Melde dich ab und wieder an, dann ist er wieder da.',
        action: 'Abmelden',
      }
    : {
        title: 'Please log in again',
        body: 'Your key for the AI assistant is missing right now. Log out and in again to get it back.',
        action: 'Log out',
      }
  return (
    <OLNotification
      type="info"
      title={text.title}
      content={
        <>
          {text.body}{' '}
          <a href="/logout">{text.action}</a>
        </>
      }
      className="my-2"
    />
  )
}
