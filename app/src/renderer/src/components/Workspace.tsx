import { WorkspaceFolders } from '../folders'
import { AudioUploadHost } from './AudioUpload'
import { toasts } from './TrashToast'
import { askDestination } from '../../../shared/askContext'
import { Tooltip } from '@base-ui/react/tooltip'
import { ActionTooltipPopup } from './ActionTooltipPopup'
import { useSidebarPeek } from '../useSidebarPeek'
import { useEffect, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, MeetingFile, AskBubble, Search, SidebarSettings, SidebarToggle, Trash2, Upload, UserRound, X } from './Icons'
import { Logo } from './Logo'
import type { AuthState, MeetingView, Folder, WidgetView } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { command, keys, onMac } from '../keys'
import { LevelBars } from './LevelBars'
import { RecordingTime } from './RecordingTime'
import { FoldersNav } from './FoldersNav'
import { FinishSetup } from './FinishSetup'
import { NotesSetup } from './NotesSetup'
import { CornerMenu } from './CornerMenu'
import { Modal, ModalClose } from './Modal'
import { AuthSettings } from './AuthSettings'

export function Workspace({ route, meeting, folders, go, back, forward, search, shortcuts, collapsed, sidebarMotion, toggleSidebar, children }: {
  meeting?: Pick<MeetingView, 'id' | 'title'>
  folders?: Folder[]
  route: string; go: (route: string) => void; back?: () => void; forward?: () => void; search: () => void; shortcuts: () => void; children: ReactNode
  collapsed: boolean; sidebarMotion: boolean; toggleSidebar: (animate?: boolean) => void
}) {
  const [recording, setRecording] = useState<WidgetView | null>(null)
  const [auth, setAuth] = useState<AuthState>()
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [granolaDismissed, setGranolaDismissed] = useState(() => {
    try { return window.localStorage.getItem('sidebar.granolaImportDismissed') === 'true' } catch { return false }
  })
  useEffect(() => {
    let active = true
    let loggedIn = false
    const take = (next: AuthState) => { if (!active) return; loggedIn = !!next.user; setAuth(next) }
    void window.cakapp.auth.state().then(take).catch(() => {})
    const offIpc = window.cakapp.auth.onChanged(take)
    const onAuthChanged = (e: Event) => {
      const next = (e as CustomEvent<AuthState>).detail
      if (next) take(next)
      else void window.cakapp.auth.state().then(take).catch(() => {})
    }
    const onFocus = () => { if (!loggedIn) void window.cakapp.auth.state().then(take).catch(() => {}) }
    window.addEventListener('cakapp:auth-changed', onAuthChanged)
    window.addEventListener('focus', onFocus)
    return () => { active = false; offIpc(); window.removeEventListener('cakapp:auth-changed', onAuthChanged); window.removeEventListener('focus', onFocus) }
  }, [])
  useEffect(() => {
    let active = true, updated = false
    const off = window.cakapp.widget.onState((view) => { updated = true; setRecording(view) })
    void window.cakapp.widget.state().then((view) => { if (active && !updated) setRecording(view) })
    const offAiFallback = window.cakapp.ai?.onFallback?.((reason) => {
      toasts.add({ title: reason, timeout: 6000 })
    })
    return () => { active = false; off(); offAiFallback?.() }
  }, [])
  const peek = useSidebarPeek(collapsed, route)
  const sidebarVisible = !collapsed || peek.open
  const sidebarLabel = collapsed ? t('Show sidebar') : t('Hide sidebar')
  const navigate = (next: string) => { if (peek.open) peek.dismiss(); go(next) }
  const note = route.startsWith('/note/')
  // a saved chat (/chat/<id>) is still under Chat
  const section = route.startsWith('/settings/') ? '/settings' : route.startsWith('/chat/') ? '/chat' : route
  const returnToRecording = recording?.kind === 'recording' && route !== `/note/${recording.meetingId}`
  useEffect(() => {
    const ask = () => {
      if (document.querySelector('[aria-modal="true"]:not([data-testid="chat-panel"]):not([data-testid="shortcuts-dialog"]), [role="alertdialog"]')) return
      ;(document.querySelector('[data-testid="shortcuts-dialog"] .shortcuts-close') as HTMLElement | null)?.click()
      const target = askDestination(route)
      if (target.kind === 'focus') document.getElementById('library-question')?.focus({ preventScroll: true })
      else if (target.kind === 'panel') document.getElementById('meeting-ask')?.click()
      else void window.cakapp.conversations.current(target.chips).then(id => go(`/chat/${id}`)).catch(error => {
        console.error('Opening Ask failed', error)
        toasts.add({ title: t("Cakapp couldn't make that change. Try again.") })
      })
    }
    const key = (e: KeyboardEvent) => {
      if (!command(e) || (onMac() && e.ctrlKey) || e.altKey || e.shiftKey || e.code !== 'KeyJ' || e.defaultPrevented) return
      e.preventDefault()
      if (!e.repeat && !e.isComposing) ask()
    }
    const fromMenu = () => { void window.cakapp.nav.takeAsk().then(pending => { if (pending) ask() }) }
    const off = window.cakapp.nav.onAsk(fromMenu)
    fromMenu()
    window.addEventListener('keydown', key)
    return () => { off(); window.removeEventListener('keydown', key) }
  }, [route, go])
  const links = [
    { route: '', label: t('Meetings'), Icon: MeetingFile },
    { route: '/chat', label: t('Ask'), Icon: AskBubble },
  ]
  const folder = route.startsWith('/folder/') ? folders?.find((s) => route === `/folder/${s.id}`) : undefined
  const current = links.find((link) => link.route === section) ?? (route.startsWith('/folder/') ? { label: folder?.name ?? t('Folder') } : undefined)
  const label = note ? (meeting && route === `/note/${meeting.id}` ? meeting.title : t('Meeting')) : route.startsWith('/settings') ? t('Settings') : route === '/trash' ? t('Trash') : current?.label ?? t('Meetings')
  const nav = (link: typeof links[number]) => <button key={link.route} data-testid={link.route === '' ? 'nav-home' : 'nav-chat'}
    data-sidebar="menu-button" aria-label={link.label} className="workspace-nav" aria-current={section === link.route || link.route === '' && route === '/meetings' ? 'page' : undefined} onClick={() => navigate(link.route)}>
    <link.Icon size={16} aria-hidden="true" /><span>{link.label}</span>
  </button>

  const sidebarToggle = <Tooltip.Root>
    <Tooltip.Trigger ref={peek.toggle} {...peek.buttonHandlers} className="ghost-btn workspace-icon workspace-folders-toggle no-drag" data-testid={collapsed ? 'sidebar-expand' : 'sidebar-collapse'}
      onClick={e => { peek.cancel(); toggleSidebar(e.detail > 0) }}
      onKeyDown={e => { if (collapsed && e.key === 'ArrowDown') { e.preventDefault(); peek.keyboard() } }}
      aria-expanded={sidebarVisible} aria-controls="workspace-sidebar" aria-keyshortcuts={onMac() ? 'Control+Meta+S' : 'Control+Shift+S'}
      aria-label={sidebarLabel} delay={1000}>
      <SidebarToggle className="flex-none sidebar-toggle-glyph rtl:-scale-x-100" size={16} aria-hidden="true" />
    </Tooltip.Trigger>
    <ActionTooltipPopup label={`${sidebarLabel} (${keys('⌃⌘S')})`} />
  </Tooltip.Root>

  return <div className={`workspace ${collapsed ? 'sidebar-collapsed' : ''}`} data-testid="workspace" {...peek.buttonPathHandlers} data-sidebar-motion={sidebarMotion} data-peeking={peek.open} data-peek-motion={peek.pointerMotion}>
    <aside ref={peek.panel} id="workspace-sidebar" className="workspace-rail" aria-label={t('Main navigation')}
      inert={!sidebarVisible} aria-hidden={!sidebarVisible} onPointerEnter={peek.cancel} onPointerLeave={peek.leave}>
      <div className="workspace-rail-head drag">
        <button type="button" className="workspace-brand no-drag" onClick={() => navigate('')} aria-label="Cakapp">
          <Logo size={20} />
          <span className="workspace-brand-name">Cakapp</span>
        </button>
        {!collapsed && sidebarToggle}
      </div>
      <div className="workspace-rail-body">
        <button className="workspace-search no-drag" data-testid="search-open" aria-label={t('Search')} title={`${t('Search')} (${keys('⌘K')})`} onClick={search}>
          <Search className="flex-none" size={14} aria-hidden="true" />
          <span>{t('Search')}</span>
          <kbd>{keys('⌘K')}</kbd>
        </button>
        <nav className="workspace-rail-nav" aria-label={t('Workspace')}>
          {links.map(nav)}
        </nav>
        <FoldersNav folders={folders} route={route} go={navigate} />
      </div>
      <div className="workspace-rail-foot">
        {!granolaDismissed && (
          <div data-testid="sidebar-import-card" className="workspace-rail-tip">
            <button type="button" data-testid="sidebar-import-granola" onClick={() => navigate('/settings/import')}>
              <Upload size={13} aria-hidden="true" />
              <span>{t('Import from Granola')}</span>
            </button>
            <button type="button" data-testid="sidebar-import-dismiss" aria-label={t('Dismiss')} className="ghost-btn"
              onClick={() => {
                setGranolaDismissed(true)
                try { window.localStorage.setItem('sidebar.granolaImportDismissed', 'true') } catch {}
              }}>
              <X size={11} aria-hidden="true" />
            </button>
          </div>
        )}
        <FinishSetup />
        <button data-testid="nav-trash" className="workspace-nav" aria-current={route === '/trash' ? 'page' : undefined} onClick={() => navigate('/trash')}>
          <Trash2 size={16} aria-hidden="true" /><span>{t('Trash')}</span>
        </button>
        <button data-testid="settings-open" className="workspace-nav" aria-current={section === '/settings' ? 'page' : undefined} onClick={() => navigate('/settings')}>
          <SidebarSettings size={16} aria-hidden="true" /><span>{t('Settings')}</span><kbd>{keys('⌘,')}</kbd>
        </button>
        <button type="button" data-testid="toolbar-auth-button" className="workspace-nav workspace-account"
          title={auth?.user ? `${auth.user.name || auth.user.email} (${t('Cloud Active')})` : t('Sign in or create account')}
          onClick={() => setAuthModalOpen(true)}>
          <UserRound size={16} aria-hidden="true" />
          <span>{auth?.user ? (auth.user.name || auth.user.email) : t('Sign in / Sign up')}</span>
        </button>
      </div>
    </aside>
    <header className="workspace-topbar drag" data-note={note} data-recording-return={returnToRecording} data-testid="titlebar">
      <div className="workspace-topbar-left no-drag">
        {collapsed && sidebarToggle}
        <span className="workspace-history">
          <button data-testid="nav-back" className="ghost-btn workspace-icon no-drag" disabled={!back && !note} onClick={back ?? (() => go(''))} aria-label={t('Back')} title={`${t('Back')} (${keys('⌘[')})`}><ChevronLeft size={14} className="rtl:-scale-x-100" aria-hidden="true" /></button>
          <button data-testid="nav-forward" className="ghost-btn workspace-icon no-drag" disabled={!forward} onClick={forward} aria-label={t('Forward')} title={`${t('Forward')} (${keys('⌘]')})`}><ChevronRight size={14} className="rtl:-scale-x-100" aria-hidden="true" /></button>
        </span>
        <span data-testid="workspace-heading" className="workspace-heading-pill" aria-current="page" title={label}>{label}</span>
      </div>
      <div className="workspace-topbar-right no-drag">
        <NotesSetup go={go} />
        {returnToRecording && <button className="workspace-recording-link no-drag" data-testid="recording-return" data-paused={recording.paused}
          aria-label={t('Open {title}', { title: recording.title })} title={t('Open {title}', { title: recording.title })} onClick={() => go(`/note/${recording.meetingId}`)}>
          <LevelBars testId="recording-return-wave" height={16} paused={recording.paused} />
          <RecordingTime view={recording} testId="recording-return-time" className="recording-return-time" />
        </button>}
        <div id="workspace-actions" className="workspace-toolbar-actions" />
        <div id="workspace-agenda-actions" className="workspace-toolbar-actions" />
        <CornerMenu visible={true} recording={recording?.kind === 'recording'} shortcuts={shortcuts} />
      </div>
    </header>
    {authModalOpen && (
      <Modal
        testId="auth-modal"
        title={auth?.user ? t('Cakapp Cloud Account') : t('Sign in or create account')}
        description={auth?.user ? t('Account connected to Cloud Web Portal.') : t('Sync your meetings and notes to the Cloud Web Portal, or continue offline in Guest Mode.')}
        onCancel={() => setAuthModalOpen(false)}
      >
        <div className="max-h-[70vh] overflow-y-auto pr-1">
          <AuthSettings onDone={() => setAuthModalOpen(false)} compact />
        </div>
        <div className="modal-actions mt-4">
          <ModalClose data-dialog-cancel className="workspace-button">{t('Close')}</ModalClose>
        </div>
      </Modal>
    )}
    <div className="workspace-content" {...peek.edgeHandlers}>
      <WorkspaceFolders value={folders}>{children}</WorkspaceFolders>
      <AudioUploadHost />
    </div>
  </div>
}
