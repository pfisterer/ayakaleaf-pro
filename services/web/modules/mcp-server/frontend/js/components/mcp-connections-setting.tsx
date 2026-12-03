import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Row, Col } from 'react-bootstrap'
import moment from 'moment'
import { deleteJSON, getJSON } from '@/infrastructure/fetch-json'
import EmailCell from '@/features/settings/components/emails/cell'
import OLButton from '@/shared/components/ol/ol-button'
import useInstanceFeatures from '@modules/instance-features/frontend/js/use-instance-features'
import McpLogo from './mcp-logo'

type Connection = {
  clientId: string
  name: string
  lastUsedAt: string
  expiresAt: string
}

// The applications connected to the MCP server with OAuth, e.g. LibreChat,
// and a way to disconnect them
function McpConnectionsSetting() {
  const { t } = useTranslation()
  const { gitBridge } = useInstanceFeatures()
  const [enabled, setEnabled] = useState(false)
  const [connections, setConnections] = useState<Connection[]>([])
  const [revoking, setRevoking] = useState<string | null>(null)

  const load = useCallback(() => {
    getJSON('/oauth/mcp/connections')
      .then(data => {
        setEnabled(data.enabled)
        setConnections(data.connections)
      })
      .catch(() => setEnabled(false))
  }, [])

  useEffect(() => {
    if (gitBridge) load()
  }, [gitBridge, load])

  const revoke = (clientId: string) => {
    setRevoking(clientId)
    deleteJSON(`/oauth/mcp/connections/${encodeURIComponent(clientId)}`)
      .catch(() => {})
      .finally(() => {
        setRevoking(null)
        load()
      })
  }

  // nothing to show without clients, or connections made before they were removed
  if (!gitBridge || (!enabled && connections.length === 0)) {
    return null
  }

  return (
    <div className="settings-widget-container">
      <div className="linking-icon-fixed-position">
        <McpLogo />
      </div>
      <div className="description-container small">
        <div className="title-row">
          <h4>{t('mcp_connections')}</h4>
        </div>
        <p className="small">{t('mcp_connections_info')}</p>
        {connections.length === 0 ? (
          <p className="small">{t('mcp_connections_none')}</p>
        ) : (
          <>
            <Row className="small">
              <Col md={4} className="d-none d-sm-block">
                <EmailCell>
                  <strong>{t('name')}</strong>
                </EmailCell>
              </Col>
              <Col md={3} className="d-none d-sm-block">
                <EmailCell>
                  <strong>{t('last_used')}</strong>
                </EmailCell>
              </Col>
              <Col md={3} className="d-none d-sm-block">
                <EmailCell>
                  <strong>{t('expires')}</strong>
                </EmailCell>
              </Col>
            </Row>
            <div className="horizontal-divider"></div>
            {connections.map(connection => (
              <Row key={connection.clientId} className="small">
                <Col md={4}>
                  <EmailCell>{connection.name}</EmailCell>
                </Col>
                <Col md={3}>
                  <EmailCell>
                    {moment(connection.lastUsedAt).format('Do MMM YYYY')}
                  </EmailCell>
                </Col>
                <Col md={3}>
                  <EmailCell>
                    {moment(connection.expiresAt).format('Do MMM YYYY')}
                  </EmailCell>
                </Col>
                <Col md={2}>
                  <EmailCell>
                    <OLButton
                      variant="danger"
                      size="sm"
                      disabled={revoking === connection.clientId}
                      onClick={() => revoke(connection.clientId)}
                    >
                      {t('revoke')}
                    </OLButton>
                  </EmailCell>
                </Col>
              </Row>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

export default McpConnectionsSetting
