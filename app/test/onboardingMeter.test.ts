import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { LevelBars } from '../src/renderer/src/components/LevelBars'
import { RecordingPill } from '../src/renderer/src/components/RecordingPill'

it('holds a single meter frame on the welcome illustration and uses the live meter on the recorder', () => {
  const render = (illustration: boolean) => renderToStaticMarkup(createElement(RecordingPill, { time: '0:24', illustration }))
  const sample = render(true)
  const wave = sample.match(/<svg data-testid="widget-wave"[\s\S]*?<\/svg>/)?.[0] ?? ''
  expect(wave).toMatch(/<svg data-testid="widget-wave"/)
  expect(wave.match(/<rect /g)).toHaveLength(5)
  expect(sample).not.toContain('non-scaling-stroke')
  const live = renderToStaticMarkup(createElement(LevelBars, { height: 16, testId: 'widget-wave', className: 'text-[var(--pill-accent)]' }))
  expect(render(false)).toContain(live)
  expect(live.match(/non-scaling-stroke/g)).toHaveLength(5)
})
