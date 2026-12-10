import { useEffect, useState } from 'react'
import { Check, CircleAlert, RotateCw, Trash2 } from './Icons'
import type { IphonePairingState } from '../../../shared/types'
import { t } from '../../../shared/i18n'

export function IphoneSettings() {
  const [state, setState] = useState<IphonePairingState>()
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    void window.cakapp.iphone?.state?.().then(setState).catch(() => {})
    return window.cakapp.iphone?.onState?.(setState)
  }, [])

  if (!state) return null

  const refresh = async () => {
    setRefreshing(true)
    try {
      const next = await window.cakapp.iphone.refreshNetwork()
      setState(next)
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <>
      <h2 className="settings-section-heading">{t('iPhone companion')}</h2>
      <div data-testid="settings-iphone" className="settings-group">
        <div className="settings-row">
          <div className="settings-row-copy">
            <p className="settings-label">
              {t('Computer name: {name}', { name: state.hostName })}
            </p>
            <p className="settings-description">
              {t('Pairing code: {code} · Re-announces automatically when Wi-Fi changes.', {
                code: state.pairingCode,
              })}
            </p>
            {state.localNetworkBlocked && (
              <p role="alert" data-testid="iphone-local-network-error" className="mt-1.5 flex items-center gap-1.5 text-xs text-danger">
                <CircleAlert size={13} aria-hidden="true" />
                <span>
                  {state.errorMessage ||
                    t('Local Network permission is blocking iPhone discovery. Allow Cakapp in System Settings → Privacy & Security → Local Network.')}
                </span>
              </p>
            )}
          </div>
          <button
            type="button"
            data-testid="iphone-refresh-network"
            disabled={refreshing}
            onClick={() => void refresh()}
            className="workspace-button settings-action"
          >
            <RotateCw size={14} aria-hidden="true" />
            {refreshing ? t('Refreshing…') : t('Refresh Wi-Fi')}
          </button>
        </div>

        {state.devices.length === 0 ? (
          <div className="settings-row">
            <div className="settings-row-copy">
              <p className="settings-description">
                {t('No iPhones paired yet. Open Cakapp on your iPhone on the same Wi-Fi network and enter pairing code {code}.', {
                  code: state.pairingCode,
                })}
              </p>
            </div>
          </div>
        ) : (
          state.devices.map((d) => (
            <div key={d.id} data-testid="iphone-paired-device" className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label flex items-center gap-2">
                  <Check size={14} aria-hidden="true" className="text-accent" />
                  <span>{d.name}</span>
                  <span className="settings-permission-status">{d.model}</span>
                </p>
                <p className="settings-description">
                  {t('Connected · {model}', { model: d.model })}
                </p>
              </div>
              <button
                type="button"
                data-testid={`iphone-unpair-${d.id}`}
                onClick={() => void window.cakapp.iphone.unpair(d.id)}
                className="workspace-button settings-action"
              >
                <Trash2 size={14} aria-hidden="true" />
                {t('Unpair')}
              </button>
            </div>
          ))
        )}
      </div>
    </>
  )
}
