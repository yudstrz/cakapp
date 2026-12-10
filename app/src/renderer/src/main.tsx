import { RendererGuard, RendererFailureTest } from './components/RendererGuard'
import { installNoteLifecycle } from './noteLifecycle'
import { installRendererErrors } from './rendererErrors'
import { installFocusNavigation } from './focusNavigation'
import { installScrollActivity } from './scrollActivity'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import './workspace.css'
import './setup.css'
import { App } from './App'
import { Prompt } from './windows/Prompt'
import { Widget } from './windows/Widget'
import { DictationOverlay } from './windows/DictationOverlay'
import { NotchIndicator } from './windows/NotchIndicator'
import { applyLanguage, useLanguage } from './i18n'

// The small prompt card and the recording widget are the same page with #prompt and #widget
const Which =
  location.hash === '#prompt'
    ? Prompt
    : location.hash === '#widget'
      ? Widget
      : location.hash === '#dictation'
        ? DictationOverlay
        : location.hash === '#notch'
          ? NotchIndicator
          : App
document.documentElement.classList.toggle('main-window', Which === App)
// Windows and Linux: the system's window buttons over the top right; Mac: traffic lights inset at top left
if (window.cakapp.platform !== 'darwin') document.documentElement.dataset.chrome = 'overlay'
else document.documentElement.dataset.mac = 'true'
installRendererErrors()
if (Which === App) { installFocusNavigation(document); installScrollActivity(document); installNoteLifecycle() }
// everything re-renders in a newly picked language, in every window at once
function Page() { useLanguage(); return <Which /> }
let mounted = false
const render = () => {
  if (mounted) return
  mounted = true
  createRoot(document.getElementById('root')!).render(<StrictMode><RendererGuard><RendererFailureTest><Page /></RendererFailureTest></RendererGuard></StrictMode>)
}
window.cakapp.settings.onLanguage(applyLanguage)
// Apply the saved language before first mount when ready quickly, without letting a slow IPC leave #root blank.
const mountTimer = setTimeout(render, 400)
window.cakapp.settings.get().then((s) => applyLanguage(s.locale), () => {}).finally(() => {
  clearTimeout(mountTimer)
  render()
})
