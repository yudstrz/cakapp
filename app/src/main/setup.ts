import { asrCandidates, pick, pickAsr, pickBySpeed, speedKey, type Catalog, type CatalogAsr, type Choice, type Hardware } from '@cakapp/picker'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ChecksumError, DiskSpaceError, ensureFile, fileNameFor, isManuallyPlaced, isVerified, partialDownloadGB, type DownloadDeps } from './downloader'
import type { InstalledModelInfo, SetupState } from '../shared/types'
import { t } from '../shared/i18n'
import { tooWeak, needsDeferredLiveSpeech } from './localCheck'

/** What the speed check found on one computer (speedKey): the model kept (null: none keeps up) and each one's time over the clip's length */
export type SpeedResult = { key: string; model: string | null; rtf: Record<string, number | null>; at: number; /** whisper had to leave the graphics card while it was timed */ gpuOff?: boolean; /** too slow for live transcription: record first, transcribe after meeting ends */ recordOnly?: boolean }
/** Windows and Linux: time a speech model on this computer (null: it ran out of time), and keep what was found */
export type SpeedDeps = {
  measure(modelPath: string): Promise<{ rtf: number | null; gpuOff?: boolean }>
  load(): SpeedResult | undefined
  save(r: SpeedResult): void
}

export type SetupDeps = {
  getHardware(): Promise<Hardware>
  /** the catalog in this build; never waits on the network */
  getCatalog(): Promise<Catalog>
  /** speech and notes models live in folders inside this one */
  modelsDir: string
  download: DownloadDeps
  /** fake mode only: treat every file as having this hash */
  sha256Override?: string
  /** waits between download retries; one retry per entry */
  retryDelaysMs?: number[]
  /** the first notes model downloads after ready: the waits between tries when it fails (the last one repeats) */
  notesRetryMs?: number[]
  upgradePreference?: { load(): boolean; save(skipped: boolean): void }
  notesPreference?: { load(): boolean; save(skipped: boolean): void }
  /** Windows and Linux: the speed check picks the speech model (a Mac never has it: turbo, as always) */
  speed?: SpeedDeps
}

/** Where the models ended up, for the parts of the app that use them; llm once the first notes model is in (after ready) */
export type Installed = { asr: string; llm?: string; recommendedLlm?: string; /** meaning search across meetings; word search works without it */ embed?: string; /** computer is too slow for live speech: record now and transcribe after meeting */ recordOnly?: boolean }

/** the first notes model keeps being tried after ready: a minute, five, then every ten (a download picks up where it stopped) */
const NOTES_RETRY_MS = [60_000, 5 * 60_000, 10 * 60_000]

const DISK_HEADROOM_GB = 10

export function isNetworkBlockedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /ECONNREFUSED|ECONNRESET|ERR_BLOCKED|HTTP (?:403|407|451)|proxy|firewall|certificate|UNABLE_TO_VERIFY|SELF_SIGNED|CERT_|SSL/i.test(msg)
}

/** Plain-English message for anything that can go wrong during setup. */
export function friendly(err: unknown): string {
  if (err instanceof DiskSpaceError) return t('The download needs {gb} GB more free space.', { gb: err.needGB })
  if (err instanceof ChecksumError) return t('The downloaded file is damaged.')
  if (isNetworkBlockedError(err)) {
    return t('Network blocked or restricted the download. Check your firewall or proxy, or place the model file manually.')
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|network|socket|HTTP \d|receiving data/i.test(msg)) {
    return t('Download interrupted. Check your connection and try again.')
  }
  return t("Setup didn't finish. Try again.")
}

/** One file to fetch: where it goes inside the models folder, and how big it is (for the progress bar) */
type Item = { url: string; sha256: string; bytes: number; dir: string; fileName: string }

const llmItem = (dir: string, c: Choice): Item => ({ url: c.build.url, sha256: c.build.sha256, bytes: c.build.sizeGB * 1e9, dir, fileName: fileNameFor(c.build.url) })

export class SetupController {
  private _state: SetupState = { phase: 'checking', fraction: 0 }
  private listeners = new Set<(s: SetupState) => void>()
  private busy = false
  private background: Promise<void> | undefined
  private backgroundItem: Item | undefined
  private firstItem: Item | undefined
  private embedItem: Item | undefined
  private setupAbort: AbortController | undefined
  private notesAbort: AbortController | undefined
  private upgradeAbort: AbortController | undefined
  private upgradeDownload: Promise<void> | undefined
  private upgradeChange: Promise<void> | undefined
  private backgroundFailed = false
  private retryNotes: (() => void) | undefined
  private paths: Installed | undefined
  private notesListeners = new Set<() => void>()
  private embedListeners = new Set<() => void>()
  /** the embedding model's download, while it keeps being tried after a failure */
  private embedding: Promise<void> | undefined
  /** Try again after an error: time the speech models again instead of trusting what was stored */
  private recheck = false

  constructor(private deps: SetupDeps) {}

  get state() { return this._state }
  onState(cb: (s: SetupState) => void) { this.listeners.add(cb); return () => this.listeners.delete(cb) }
  private set(s: SetupState) {
    // the bar only moves forward, and only speaks up when a whole percent changes
    const prev = this._state
    if (s.phase === prev.phase && s.phase === 'downloading') {
      s = { ...s, fraction: Math.max(s.fraction, prev.fraction) }
      if (Math.floor(s.fraction * 100) === Math.floor(prev.fraction * 100)) { this._state = s; return }
    }
    this._state = s
    for (const l of this.listeners) l(s)
  }

  /** Where the models are, once setup is ready. The notes models show up when their downloads finish. */
  installed(): Installed | undefined { return this.paths }

  notesPath() { return this.paths?.recommendedLlm ?? this.paths?.llm }

  /** Lists model files currently present in the local models folder along with file size and whether each is in active use. */
  modelsInventory(): InstalledModelInfo[] {
    const active = new Set([this.paths?.asr, this.notesPath(), this.paths?.embed].filter((p): p is string => !!p))
    const dirs: Array<{ kind: InstalledModelInfo['kind']; dir: string }> = [
      { kind: 'asr', dir: join(this.deps.modelsDir, 'asr') },
      { kind: 'llm', dir: join(this.deps.modelsDir, 'llm') },
      { kind: 'embed', dir: join(this.deps.modelsDir, 'embed') },
    ]
    const out: InstalledModelInfo[] = []
    for (const { kind, dir } of dirs) {
      if (!existsSync(dir)) continue
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isFile() || !/\.(gguf|bin)$/i.test(entry.name)) continue
          const full = join(dir, entry.name)
          try {
            const size = statSync(full).size
            if (size > 0) out.push({ name: entry.name, kind, bytes: size, inUse: active.has(full), path: full })
          } catch { /* ignore transiently deleted files */ }
        }
      } catch { /* ignore unreadable dirs */ }
    }
    return out.sort((a, b) => Number(b.inUse) - Number(a.inUse) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  }

  /** The engine has disposed the old model and successfully loaded this one, inside the serial job queue. */
  notesModelLoaded(path: string) {
    const first = this.paths?.llm
    if (!first || first === path || path !== this.paths?.recommendedLlm || this.upgradeChange) return
    try {
      this.removeFiles(first)
      this.paths = { ...this.paths!, llm: undefined }
    } catch (err) { console.warn('could not remove the first notes model', err) }
  }

  private removeFiles(path: string) {
    for (const suffix of ['.ok', '.part', '']) rmSync(path + suffix, { force: true })
  }

  downloadNotesModel() {
    this.deps.notesPreference?.save(false)
    if (this.firstItem && this.embedItem && !this.notesAbort && !this.paths?.llm) {
      this.startNotes(this.firstItem, this.embedItem)
    }
  }

  async skipNotesDownload(): Promise<void> {
    this.deps.notesPreference?.save(true)
    this.notesAbort?.abort()
    this.notesAbort = undefined
    this.retryNotes?.()
    this.upgradeAbort?.abort()
    this.cleanPartialFiles()
    this.set({
      ...this._state,
      notesDownloading: undefined,
      notesFraction: undefined,
      notesTotalBytes: undefined,
      notesEtaSec: undefined,
      notesError: undefined,
      notesUpgradePending: undefined,
      notesUpgradeDownloading: undefined,
      notesUpgradeFraction: undefined,
      notesUpgradeTotalBytes: undefined,
      notesUpgradeEtaSec: undefined,
      notesUpgradeError: undefined,
    })
    await this.background?.catch(() => {})
  }

  /** Cancel all pending/active downloads (speech, notes, embedding, upgrade) and mark setup ready for Cloud AI mode. */
  async useCloudModeOnly(): Promise<void> {
    this.deps.notesPreference?.save(true)
    this.deps.upgradePreference?.save(true)
    this.setupAbort?.abort()
    this.notesAbort?.abort()
    this.notesAbort = undefined
    this.retryNotes?.()
    this.upgradeAbort?.abort()
    this.cleanPartialFiles()
    this.paths ??= { asr: '' }
    this.set({
      phase: 'ready',
      fraction: 1,
      message: undefined,
      networkBlocked: undefined,
      notesDownloading: undefined,
      notesFraction: undefined,
      notesTotalBytes: undefined,
      notesEtaSec: undefined,
      notesError: undefined,
      notesUpgradePending: undefined,
      notesUpgradeDownloading: undefined,
      notesUpgradeFraction: undefined,
      notesUpgradeTotalBytes: undefined,
      notesUpgradeEtaSec: undefined,
      notesUpgradeError: undefined,
    })
    await this.background?.catch(() => {})
  }

  private cleanPartialFiles() {
    if (this.firstItem) rmSync(join(this.firstItem.dir, this.firstItem.fileName + '.part'), { force: true })
    if (this.backgroundItem) rmSync(join(this.backgroundItem.dir, this.backgroundItem.fileName + '.part'), { force: true })
    if (this.embedItem) rmSync(join(this.embedItem.dir, this.embedItem.fileName + '.part'), { force: true })
    for (const sub of ['asr', 'llm', 'embed']) {
      const dir = join(this.deps.modelsDir, sub)
      if (!existsSync(dir)) continue
      try {
        for (const f of readdirSync(dir)) if (f.endsWith('.part')) rmSync(join(dir, f), { force: true })
      } catch { /* ignore cleanup error */ }
    }
  }

  downloadUpgrade() {
    if (!this.backgroundItem || this.upgradeChange || this.upgradeAbort || this.paths?.recommendedLlm) return
    this.deps.upgradePreference?.save(false)
    this.set({ ...this._state, notesUpgradeSkipped: false, notesUpgradePending: true, notesUpgradeError: undefined })
    if (this.notesPath()) void this.startBackground(this.backgroundItem)
  }

  skipUpgrade(): Promise<void> {
    if (this.upgradeChange) return this.upgradeChange
    if (!this.backgroundItem || this.paths?.recommendedLlm) return Promise.resolve()
    this.deps.upgradePreference?.save(true)
    this.upgradeAbort?.abort()
    this.set({ ...this._state, notesUpgradeSkipped: true, notesUpgradePending: undefined })
    return this.changeUpgrade(async () => {
      await this.upgradeDownload
      this.removeFiles(join(this.backgroundItem!.dir, this.backgroundItem!.fileName))
      this.backgroundFailed = false
      this.set({ ...this._state, notesUpgradeDownloading: undefined, notesUpgradeFraction: undefined, notesUpgradeTotalBytes: undefined, notesUpgradeEtaSec: undefined, notesUpgradeError: undefined })
    })
  }

  /** Restore the first model before scheduling removal between jobs, after a confirmed engine unload. */
  removeUpgrade(retire: (remove: () => void) => Promise<void>): Promise<void> {
    if (this.upgradeChange) return this.upgradeChange
    const path = this.paths?.recommendedLlm
    if (!path || !this.firstItem) return Promise.resolve()
    return this.changeUpgrade(async () => {
      const item = this.firstItem!
      let shown = 0
      if (!isVerified(item.dir, item.fileName, this.sha(item))) this.set({ ...this._state, notesRestoreFraction: 0, notesRestoreTotalBytes: item.bytes })
      const first = await this.fetch(item, p => {
        const pct = Math.floor(p.fraction * 100)
        if (pct !== shown) {
          shown = pct
          this.set({ ...this._state, notesRestoreFraction: p.fraction, notesRestoreTotalBytes: item.bytes, notesRestoreEtaSec: p.etaSec > 0 && Number.isFinite(p.etaSec) ? p.etaSec : undefined })
        }
      }).finally(() => {
        this.set({ ...this._state, notesRestoreFraction: undefined, notesRestoreTotalBytes: undefined, notesRestoreEtaSec: undefined })
      })
      this.paths = { ...this.paths!, llm: first }
      await retire(() => {
        this.deps.upgradePreference?.save(true)
        this.removeFiles(path)
        this.paths = { ...this.paths!, recommendedLlm: undefined }
        this.set({ ...this._state, notesUpgradeInstalled: false, notesUpgradeSkipped: true })
      })
    })
  }

  private changeUpgrade(run: () => Promise<void>): Promise<void> {
    this.set({ ...this._state, notesUpgradeChanging: true })
    this.upgradeChange = Promise.resolve().then(run).finally(() => {
      this.upgradeChange = undefined
      this.set({ ...this._state, notesUpgradeChanging: undefined })
    })
    return this.upgradeChange
  }

  /** called once the first notes model is on the Mac (at ready when it already was) */
  onNotesModel(cb: () => void) { this.notesListeners.add(cb); return () => this.notesListeners.delete(cb) }

  /** called once the embedding model is on the Mac (at ready when it already was) */
  onEmbedModel(cb: () => void) { this.embedListeners.add(cb); return () => this.embedListeners.delete(cb) }

  /** Resolves when the notes and embedding models have finished downloading (or the bigger one gave up). Ready never waits for them. */
  async idle(): Promise<void> {
    await this.background
    await this.upgradeDownload
    await this.embedding
  }

  async start() {
    if (this.busy) return
    this.busy = true
    try { await this.run() } finally { this.busy = false }
  }

  /** Retry setup, start deferred/optional local setup from Cloud-only mode, wake the first-model wait, or retry the bigger model. */
  async retry() {
    if (
      this._state.phase === 'error' ||
      (this._state.phase === 'checking' && !this.busy && !this.paths) ||
      (this._state.phase === 'ready' && !this.paths?.asr && !this.busy)
    ) {
      if (this._state.phase !== 'checking') this.recheck = true
      if (!this.paths?.asr) this.paths = undefined
      return this.start()
    }
    if (this.retryNotes) { this.retryNotes(); return }
    if (this._state.phase === 'ready' && this.backgroundFailed) this.downloadUpgrade()
  }

  private async run() {
    const abort = new AbortController()
    this.setupAbort = abort
    this.set({ phase: 'checking', fraction: 0 })
    try {
      const [hw, catalog] = await Promise.all([this.deps.getHardware(), this.deps.getCatalog()])
      const llm = pick(hw, catalog.models)
      const weak = tooWeak(hw, !!llm.recommended)
      if (!llm.recommended || weak) return this.set({ phase: 'error', fraction: 0, message: weak ?? '' })

      // The first notes model is the starter when it downloads faster than the pick; otherwise the pick itself.
      const starter = llm.starter && llm.starter.build.sizeGB < llm.recommended.build.sizeGB ? llm.starter : llm.recommended
      const later = starter === llm.recommended ? undefined : llm.recommended
      console.info('NOTES', `notes models for this computer: ${starter.model.id}${later ? `, then ${later.model.id}` : ''} (graphics ${hw.gpu.kind}${hw.gpu.name ? ` ${hw.gpu.name}` : ''}, ${hw.totalRamGB} GB)`)
      const dirs = { asr: join(this.deps.modelsDir, 'asr'), llm: join(this.deps.modelsDir, 'llm'), embed: join(this.deps.modelsDir, 'embed') }

      // Speech first: ready (recording works) once it is in. The notes models come after.
      let asr = pickAsr(hw, catalog)
      const asrItem = (m: CatalogAsr): Item => ({ url: m.url, sha256: m.sha256, bytes: m.bytes, dir: dirs.asr, fileName: fileNameFor(m.url) })
      // whisper-server is built into the app (catalog.whisperServer.bundled), so only the speech model is downloaded for it.
      const starterItem = llmItem(dirs.llm, starter)
      this.firstItem = starterItem
      this.backgroundItem = later && llmItem(dirs.llm, later)
      const bigger = this.backgroundItem
      const hasUpgrade = !!bigger && this.hasModelFile(bigger)
      const skipped = this.deps.upgradePreference?.load() ?? false
      const e = catalog.embedding
      const embedItem: Item = { url: e.url, sha256: e.sha256, bytes: e.bytes, dir: dirs.embed, fileName: fileNameFor(e.url) }

      // Windows and Linux: the speed check's stored pick for this computer, or the models it will time, best first.
      // Computers too slow for live speech record first and transcribe after the meeting finishes.
      const lowCores = needsDeferredLiveSpeech(hw)
      const speed = hw.os === 'darwin' || lowCores ? undefined : this.deps.speed
      const key = speedKey(hw)
      const saved = speed && !this.recheck ? speed.load() : undefined
      this.recheck = false
      const known = saved?.key === key ? saved : undefined
      const candidates = speed ? asrCandidates(hw, catalog) : []
      let recordOnly = lowCores || (!!speed && (known?.model === null || !candidates.length))
      const keep = known && candidates.find((a) => a.id === known.model)
      const slowest = candidates.at(-1) ?? asr.model

      const waitFor: Item[] = [asrItem(recordOnly ? slowest : speed ? keep ?? candidates[0] : asr.model)]
      const total = waitFor.reduce((n, i) => n + i.bytes, 0)
      const skipLocalNotes = this.deps.notesPreference?.load() === true
      // room for the first notes model too, unless Cloud AI mode skipped local notes downloads
      await this.checkDisk([...waitFor, ...(!skipLocalNotes && !hasUpgrade ? [starterItem] : []), ...(skipLocalNotes ? [] : [embedItem])])

      let done = 0
      const report = (item: Item, fraction: number) => this.set({ phase: 'downloading', fraction: Math.min(1, (done + item.bytes * fraction) / total) })
      const get = async (item: Item) => {
        // already on disk: no progress to show, so a finished install goes straight to ready
        if (!this.hasModelFile(item)) report(item, 0)
        const path = await this.fetch(item, (p) => report(item, p.fraction), abort.signal)
        done += item.bytes
        return path
      }

      // speech: if the first choice downloads corrupted twice, the smaller one takes its place
      const tried: string[] = []
      let asrPath: string | undefined
      if (recordOnly) asrPath = await get(asrItem(slowest))
      else if (speed && keep) asrPath = await get(asrItem(keep))
      else if (speed) {
        const r = await this.timeSpeech(speed, candidates, get, asrItem)
        recordOnly = !!r.result.recordOnly
        speed.save({ key, ...r.result, at: Date.now() })
        asrPath = r.path ?? (await get(asrItem(slowest)))
      }
      while (!asrPath) {
        try { asrPath = await get(asrItem(asr.model)) } catch (err) {
          if (!(err instanceof ChecksumError) || !asr.fallback) throw err
          tried.push(asr.model.id)
          asr = pickAsr(hw, catalog, { exclude: tried })
        }
      }
      this.paths = { asr: asrPath, ...(recordOnly ? { recordOnly: true } : {}) }
      if (hasUpgrade) {
        this.paths.recommendedLlm = join(bigger!.dir, bigger!.fileName)
        if (this.hasModelFile(starterItem)) this.paths.llm = join(starterItem.dir, starterItem.fileName)
      }
      this.set({ phase: 'ready', fraction: 1, notesUpgradeBytes: bigger?.bytes, notesUpgradeSkipped: skipped, notesUpgradeInstalled: hasUpgrade })
      this.startNotes(starterItem, embedItem)
    } catch (err) {
      if (abort.signal.aborted) return
      console.error('setup failed', err)
      this.set({ phase: 'error', fraction: this._state.fraction, message: friendly(err), ...(isNetworkBlockedError(err) ? { networkBlocked: true } : {}) })
    }
  }

  /**
   * Windows and Linux: download each speech model in turn and time it on a short clip, until one reads two voices as fast
   * as they talk. The ones that were too slow are deleted again. A model that downloads corrupted is skipped.
   */
  private async timeSpeech(speed: SpeedDeps, candidates: CatalogAsr[], get: (i: Item) => Promise<string>, asrItem: (m: CatalogAsr) => Item) {
    const paths = new Map<string, string>()
    let gpuOff = false
    const r = await pickBySpeed(candidates, async (m) => {
      try { paths.set(m.id, await get(asrItem(m))) } catch (err) {
        if (err instanceof ChecksumError) { console.warn(`speed check: ${m.id} downloaded corrupted, trying the next one`); return null }
        throw err
      }
      // "Preparing the transcription model" while it is timed
      this.set({ phase: 'downloading', fraction: 1 })
      let t: { rtf: number | null; gpuOff?: boolean }
      try {
        t = await speed.measure(paths.get(m.id)!)
      } catch (err) {
        console.warn(`speed check: measuring ${m.id} failed, using default RTF fallback`, err)
        t = { rtf: 0.5, gpuOff: true }
      }
      if (t.gpuOff) gpuOff = true
      console.log(`speed check: ${m.id} took ${t.rtf === null ? 'too long' : `${t.rtf.toFixed(2)} x`} the clip's length`)
      return t.rtf
    // small may lag a little behind live: base and tiny are very weak outside English (#107)
    }, { lagsOk: (m) => m.id.startsWith('whisper-small') })
    const chosenModel = r.model ?? candidates.at(-1) ?? candidates[0]
    for (const [id, p] of paths) if (id !== chosenModel?.id) rmSync(p, { force: true })
    const chosenPath = (r.model && paths.get(r.model.id)) ?? (chosenModel ? paths.get(chosenModel.id) : undefined)
    return { path: chosenPath, result: { model: r.model ? chosenModel?.id ?? null : null, rtf: r.rtf, ...(r.model ? {} : { recordOnly: true }), ...(gpuOff ? { gpuOff } : {}) } }
  }

  /**
   * The first notes model downloads while Cakapp already records: it is tried until it lands (meetings recorded
   * meanwhile get their notes then). The bigger one follows.
   */
  private startNotes(first: Item, embed: Item) {
    this.embedItem = embed
    const already = isVerified(first.dir, first.fileName, this.sha(first))
    if (!already && !this.paths?.recommendedLlm && this.deps.notesPreference?.load()) {
      console.info('NOTES', 'skipping local notes model download (Cloud AI mode active)')
      return
    }
    const abort = new AbortController()
    this.notesAbort = abort
    this.background = (async () => {
      const waits = this.deps.notesRetryMs ?? NOTES_RETRY_MS
      // Waiting notes show whole percents; every 10% goes in the log.
      let shown = -1, logged = -1
      const progress = (p: { fraction: number; etaSec: number }) => {
        if (abort.signal.aborted) return
        const pct = Math.floor(p.fraction * 100)
        if (Math.floor(pct / 10) > logged) { logged = Math.floor(pct / 10); console.info('NOTES', `notes model download ${pct}%`) }
        if (pct !== shown) { shown = pct; this.set({ ...this._state, notesFraction: p.fraction, notesEtaSec: p.etaSec > 0 && Number.isFinite(p.etaSec) ? p.etaSec : undefined }) }
      }
      if (!already && !this.paths?.recommendedLlm) console.info('NOTES', `downloading the notes model ${first.fileName}`)
      for (let i = 0; !this.paths?.recommendedLlm && !abort.signal.aborted; i++) {
        shown = -1
        this.set({ ...this._state, notesError: undefined, ...(already ? {} : { notesDownloading: true, notesFraction: 0, notesTotalBytes: first.bytes, notesEtaSec: undefined }) })
        try {
          const path = await this.fetch(first, already ? undefined : progress, abort.signal)
          if (abort.signal.aborted) return
          if (this.paths) this.paths = { ...this.paths, llm: path }
          if (!already) console.info('NOTES', 'the notes model is in')
          this.set({ ...this._state, notesFraction: undefined, notesDownloading: undefined, notesTotalBytes: undefined, notesEtaSec: undefined, notesUpgradePending: !!this.backgroundItem && !this._state.notesUpgradeSkipped })
          break
        } catch (err) {
          if (abort.signal.aborted) return
          console.warn('the notes model did not download yet, trying again', err)
          await new Promise<void>((resolve) => {
            const wake = () => { clearTimeout(timer); this.retryNotes = undefined; resolve() }
            const timer = setTimeout(wake, waits[Math.min(i, waits.length - 1)])
            this.retryNotes = wake
            this.set({ ...this._state, notesError: friendly(err), notesDownloading: undefined, notesEtaSec: undefined })
          })
        }
      }
      if (this.notesAbort === abort) this.notesAbort = undefined
      if (!abort.signal.aborted) {
        for (const l of this.notesListeners) { try { l() } catch (e) { console.error('notes model listener failed', e) } }
      }
    })()
    this.background = this.background.then(() => { if (!abort.signal.aborted) return this.startEmbedding(embed) })
    this.background = this.background.then(() => { if (!abort.signal.aborted && this.backgroundItem) return this.startBackground(this.backgroundItem) })
  }

  /**
   * The embedding model (meaning search across meetings), small, after the first notes model. One try first, so the
   * bigger notes model never waits on it; failing, it keeps being tried meanwhile. Chat works on words until it lands.
   */
  private async startEmbedding(item: Item) {
    const landed = (path: string) => {
      if (this.paths) this.paths = { ...this.paths, embed: path }
      for (const l of this.embedListeners) { try { l() } catch (e) { console.error('embedding model listener failed', e) } }
    }
    try { landed(await this.fetch(item)); return } catch (err) { console.warn('the embedding model did not download yet, trying again', err) }
    const waits = this.deps.notesRetryMs ?? NOTES_RETRY_MS
    this.embedding = (async () => {
      for (let i = 0; ; i++) {
        await new Promise((r) => setTimeout(r, waits[Math.min(i, waits.length - 1)]))
        try { landed(await this.fetch(item)); return } catch (err) { console.warn('the embedding model did not download yet, trying again', err) }
      }
    })()
  }

  /** The bigger notes model downloads while Cakapp is already usable. Failing here is not an error screen. */
  private startBackground(item: Item): Promise<void> {
    if (this._state.notesUpgradeSkipped || this.upgradeChange || this.paths?.recommendedLlm) return Promise.resolve()
    if (this.upgradeAbort) return this.upgradeDownload!
    const abort = new AbortController()
    this.upgradeAbort = abort
    this.backgroundFailed = false
    const already = isVerified(item.dir, item.fileName, this.sha(item))
    if (!already) console.info('NOTES', `downloading the bigger notes model ${item.fileName} (${(item.bytes / 1e9).toFixed(1)} GB)`)
    let shown = -1
    const progress = (p: { fraction: number; etaSec: number }) => {
      if (abort.signal.aborted) return
      const pct = Math.floor(p.fraction * 100)
      if (pct !== shown) {
        shown = pct
        this.set({ ...this._state, notesUpgradeFraction: p.fraction, notesUpgradeEtaSec: p.etaSec > 0 && Number.isFinite(p.etaSec) ? p.etaSec : undefined })
      }
    }
    if (!already) this.set({ ...this._state, notesUpgradePending: undefined, notesUpgradeDownloading: true, notesUpgradeFraction: 0, notesUpgradeTotalBytes: item.bytes, notesUpgradeEtaSec: undefined, notesUpgradeError: undefined })
    this.upgradeDownload = this.fetch(item, already ? undefined : progress, abort.signal).then((path) => {
      abort.signal.throwIfAborted()
      if (!already) console.info('NOTES', 'the bigger notes model is in')
      if (this.paths) this.paths = { ...this.paths, recommendedLlm: path }
      this.set({ ...this._state, notesUpgradeInstalled: true, notesUpgradePending: undefined, notesUpgradeDownloading: undefined, notesUpgradeFraction: undefined, notesUpgradeTotalBytes: undefined, notesUpgradeEtaSec: undefined, notesUpgradeError: undefined })
    }).catch((err) => {
      if (abort.signal.aborted) return
      this.backgroundFailed = true
      console.warn('the bigger notes model did not download', err)
      this.set({ ...this._state, notesUpgradeDownloading: undefined, notesUpgradeEtaSec: undefined, notesUpgradeError: friendly(err) })
    }).finally(() => { this.upgradeAbort = undefined })
    return this.upgradeDownload
  }

  private hasModelFile(i: Item) {
    return isVerified(i.dir, i.fileName, this.sha(i)) || isManuallyPlaced(i.dir, i.fileName)
  }

  private async checkDisk(items: Item[]) {
    const missing = items.filter((i) => !this.hasModelFile(i))
    if (!missing.length) return
    const need = missing.reduce((n, i) => n + i.bytes / 1e9 - partialDownloadGB(i.dir, i.fileName), 0) + DISK_HEADROOM_GB - (await this.deps.download.freeDiskGB(this.deps.modelsDir))
    if (need > 0) throw new DiskSpaceError(Math.ceil(need))
  }

  private sha(i: Item) { return this.deps.sha256Override ?? i.sha256 }

  /** Download (or reuse) a verified or manually-placed file, retrying transient failures. */
  private async fetch(i: Item, onProgress?: (p: { fraction: number; etaSec: number }) => void, signal?: AbortSignal): Promise<string> {
    if (isManuallyPlaced(i.dir, i.fileName)) {
      console.info('NOTES', `using manually placed model ${i.fileName}`)
      return join(i.dir, i.fileName)
    }
    const delays = this.deps.retryDelaysMs ?? [2000, 8000]
    for (let attempt = 0; ; attempt++) {
      try {
        signal?.throwIfAborted()
        return await ensureFile({ url: i.url, sha256: this.sha(i), sizeGB: i.bytes / 1e9, dir: i.dir, fileName: i.fileName, onProgress, signal }, this.deps.download)
      } catch (err) {
        signal?.throwIfAborted()
        if (err instanceof DiskSpaceError || err instanceof ChecksumError || attempt >= delays.length) throw err
        await delay(delays[attempt], undefined, { signal })
      }
    }
  }
}

