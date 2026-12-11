import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')

it('scrolls the agenda header and events together within the narrow grid row', () => {
  const narrow = css.slice(css.indexOf('@container (max-width:520px)')).split(/^}/m)[0]
  expect(narrow).toMatch(/\.native-agenda\s*\{[^}]*overflow-y:\s*auto/)
  expect(narrow).toMatch(/\.agenda-scroll\s*\{[^}]*overflow:\s*visible/)
})

it('slides the agenda overlay out of the way when closed while keeping the library full width', () => {
  expect(css).toContain('.native-home[data-agenda-open=false] .home-agenda-panel { transform:translateX(100%);opacity:0;pointer-events:none; }')
  expect(css).toContain('.workspace:dir(rtl) .native-home[data-agenda-open=false] .home-agenda-panel { transform:translateX(-100%); }')
})

it('sizes the 236px collapsible left rail and centers reading content cleanly', () => {
  const rail = Number(css.match(/--rail-width:(\d+)px/)?.[1])
  const contentMax = Number(css.match(/\.native-library>\* \{ max-width:(\d+)px;margin-inline:auto; \}/)?.[1])
  expect(rail).toBe(236)
  expect(contentMax).toBe(820)
  expect(css).toContain('.workspace.sidebar-collapsed { grid-template-columns:0 minmax(0,1fr); }')
  expect(css).toContain('.native-meeting-row { position:relative;display:grid;grid-template-columns:minmax(0,1fr) max-content;')
})
