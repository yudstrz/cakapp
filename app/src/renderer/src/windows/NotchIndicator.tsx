import { useEffect, useState } from 'react'
import { LevelBars } from '../components/LevelBars'
import { RecordingTime } from '../components/RecordingTime'
import type { WidgetView } from '../../../shared/types'

/**
 * Compact background recording pill tucked around the Mac hardware notch.
 */
export function NotchIndicator() {
  const [view, setView] = useState<WidgetView | null>(null)

  useEffect(() => {
    void window.cakapp.widget.state().then(setView).catch(() => {})
    return window.cakapp.widget.onState(setView)
  }, [])

  if (!view || view.kind !== 'recording') {
    return <div data-testid="notch-indicator-idle" className="h-full" />
  }

  return (
    <div data-testid="notch-indicator" data-paused={view.paused ? 'true' : 'false'} className="notch-pill">
      <span className="notch-pill-dot" aria-hidden="true" />
      <span className="notch-pill-spacer" aria-hidden="true" />
      <div className="notch-pill-right">
        <LevelBars testId="notch-level-bars" height={12} paused={view.paused} />
        <RecordingTime view={view} className="notch-pill-time" />
      </div>
    </div>
  )
}
