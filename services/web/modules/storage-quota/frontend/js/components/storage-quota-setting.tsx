import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getJSON } from '@/infrastructure/fetch-json'

type Status = { usedMB: number; quotaMB: number }

// "Storage: X of Y MB" for the projects the user owns, in the account settings; nothing without a limit
function StorageQuotaSetting() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<Status | null>(null)

  useEffect(() => {
    getJSON('/user/storage-quota')
      .then(data => setStatus(data))
      .catch(() => setStatus(null))
  }, [])

  if (!status || !status.quotaMB) {
    return null
  }

  const full = status.usedMB >= status.quotaMB
  return (
    <>
      <hr />
      <h3>{t('storage_quota')}</h3>
      <p className={full ? 'text-danger' : undefined}>
        {t('storage_quota_usage', {
          used: status.usedMB,
          quota: status.quotaMB,
        })}
      </p>
      <p className="small text-muted">{t('storage_quota_info')}</p>
    </>
  )
}

export default StorageQuotaSetting
