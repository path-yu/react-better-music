import {
  app,
  BrowserWindow,
  BuildConfig,
  GlobalShortcut,
  Screen,
  Tray,
  Utils,
  type ElectrobunEvent,
} from 'electrobun/main'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { acquireInstanceLock, releaseInstanceLock } from './instanceLock'
import { LYRICS_WINDOW_HTML } from './lyricsWindowHtml'
import { MINI_PLAYER_HTML } from './miniPlayerHtml'
import { applyWindowIcon } from './windowIcon'
import {
  configureSpleeter,
  createSpleeterJob,
  getSpleeterJob,
  getSpleeterStem,
  setSpleeterInstallRoot,
  setSpleeterLibraryRoot,
  spleeterStatus,
  startSpleeterInstall,
  uninstallSpleeter,
} from './spleeter'

const APP_DATA_DIR = join(process.env.LOCALAPPDATA ?? homedir(), 'com.qimiao.music')
configureSpleeter(APP_DATA_DIR)

function spleeterAudioType(path: string) {
  switch (extname(path).toLowerCase()) {
    case '.mp3':
      return 'audio/mpeg'
    case '.ogg':
      return 'audio/ogg'
    case '.m4a':
      return 'audio/mp4'
    case '.flac':
      return 'audio/flac'
    default:
      return 'audio/wav'
  }
}
const BRIDGE_TOKEN = crypto.randomUUID()
const STARTED_AT = Date.now()
const STARTUP_LOG = join(APP_DATA_DIR, 'startup.log')

/* ------------------------------- updates --------------------------------- */
/**
 * Installer-based updates.
 *
 * Electrobun's built-in Updater only works when the app lives in its managed
 * root (%LOCALAPPDATA%\<identifier>\<channel>\app). Our Inno Setup installer
 * lets users pick any directory, so instead of swapping the app bundle we
 * download the latest `win-x64-Setup-Custom.exe` from the GitHub release and
 * run it. The installer keeps the same AppId with UsePreviousAppDir=yes, so it
 * upgrades in place wherever the user installed it.
 */

const UPDATE_DIR = join(APP_DATA_DIR, 'updates')
/** Metadata written by scripts/installer/build.mjs and uploaded last. */
const INSTALLER_MANIFEST = 'win-x64-Setup-Custom.json'
/** Older releases only have Electrobun's manifest; use it for the version. */
const LEGACY_MANIFEST = 'stable-win-x64-update.json'
const DEFAULT_INSTALLER_FILE = 'win-x64-Setup-Custom.exe'
/** Abort a download when no bytes arrive for this long. */
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000

type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error'

interface RemoteInstaller {
  version: string
  file: string
  size?: number
  sha256?: string
}

interface InstallerUpdateState {
  phase: UpdatePhase
  remote: RemoteInstaller | null
  downloadedBytes: number
  totalBytes: number
  installerPath: string | null
  error: string
  checkedAt: number | null
  /** Last phase/progress change; the settings card uses it for a stall hint. */
  updatedAt: number
}

let updateState: InstallerUpdateState = {
  phase: 'idle',
  remote: null,
  downloadedBytes: 0,
  totalBytes: 0,
  installerPath: null,
  error: '',
  checkedAt: null,
  updatedAt: Date.now(),
}
let updateCheckInFlight: Promise<void> | null = null
let updateDownloadInFlight: Promise<void> | null = null

function setUpdateState(patch: Partial<InstallerUpdateState>) {
  updateState = { ...updateState, ...patch, updatedAt: Date.now() }
}

function updatesSupported() {
  return BuildConfig.getSync().isPackaged && process.platform === 'win32'
}

function errorText(error: unknown) {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return '连接超时，请检查网络或代理设置是否能访问 GitHub'
    }
    return error.message
  }
  return String(error)
}

/** Compare dotted versions numerically (1.10.0 > 1.9.0), ignoring a `v` prefix. */
function compareVersions(a: string, b: string) {
  const parse = (value: string) =>
    value
      .trim()
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => Number.parseInt(part, 10) || 0)
  const left = parse(a)
  const right = parse(b)
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function isNewerRelease(remote?: string | null, local?: string | null) {
  if (!remote || !local) return false
  return compareVersions(remote, local) > 0
}

const SAFE_VERSION = /^v?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?$/
const SAFE_INSTALLER_FILE = /^[A-Za-z0-9._-]+\.exe$/
const SHA256_HEX = /^[a-f0-9]{64}$/

interface LocalUpdateInfo {
  version: string
  hash: string
  baseUrl: string
  channel: string
  name: string
  identifier: string
}

let localUpdateInfoCache: LocalUpdateInfo | null = null

/**
 * Read the bundled version metadata directly instead of asking Electrobun's
 * native updater. Our updates download and launch the Inno Setup installer, so
 * only the local metadata is needed; the native updater rejects custom install
 * locations and would otherwise block the whole update card.
 */
function getLocalUpdateInfo(): LocalUpdateInfo {
  if (localUpdateInfoCache) return localUpdateInfoCache
  const candidates = new Set<string>()
  candidates.add(resolve(join(import.meta.dir, '..', '..')))
  candidates.add(resolve(dirname(process.execPath), '..', 'Resources'))
  if (process.argv0) {
    candidates.add(resolve(dirname(process.argv0), '..', 'Resources'))
  }
  candidates.add(resolve(process.cwd(), 'Resources'))
  candidates.add(resolve(process.cwd()))

  for (const dir of candidates) {
    const file = join(dir, 'version.json')
    if (!existsSync(file)) continue
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<
        string,
        unknown
      >
      const version = String(raw.version ?? '')
        .replace(/^v/i, '')
        .trim()
      if (!version) continue
      const info: LocalUpdateInfo = {
        version,
        hash: String(raw.hash ?? ''),
        baseUrl: String(raw.baseUrl ?? ''),
        channel: String(raw.channel ?? 'stable'),
        name: String(raw.name ?? ''),
        identifier: String(raw.identifier ?? ''),
      }
      localUpdateInfoCache = info
      return info
    } catch {
      continue
    }
  }
  throw new Error('未找到应用版本信息（Resources/version.json）')
}

function updateUnavailableReason(local: { baseUrl?: string; channel?: string }) {
  if (!local.baseUrl) return '未配置 release.baseUrl'
  if (local.channel === 'dev' || local.channel === 'development') {
    return '开发版不启用自动更新'
  }
  return ''
}

function releaseAssetUrl(baseUrl: string, file: string) {
  return `${baseUrl.replace(/\/+$/, '')}/${encodeURIComponent(file)}`
}

/** Returns null on 404 so callers can fall back to an older manifest. */
async function fetchReleaseJson(baseUrl: string, file: string) {
  const response = await fetch(
    `${releaseAssetUrl(baseUrl, file)}?t=${Date.now()}`,
    {
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(20_000),
    },
  )
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`获取 ${file} 失败（HTTP ${response.status}）`)
  try {
    return (await response.json()) as Record<string, unknown>
  } catch {
    throw new Error(`${file} 不是有效的 JSON`)
  }
}

async function resolveRemoteInstaller(
  baseUrl: string,
  identifier: string,
): Promise<RemoteInstaller> {
  const manifest = await fetchReleaseJson(baseUrl, INSTALLER_MANIFEST)
  if (manifest) {
    const version = String(manifest.version ?? '')
    const file = String(manifest.file ?? DEFAULT_INSTALLER_FILE)
    const sha256 =
      typeof manifest.sha256 === 'string' ? manifest.sha256.toLowerCase() : ''
    const size = Number(manifest.size)
    if (
      typeof manifest.identifier === 'string' &&
      identifier &&
      manifest.identifier !== identifier
    ) {
      throw new Error('更新清单与当前应用不匹配')
    }
    if (!SAFE_VERSION.test(version) || !SAFE_INSTALLER_FILE.test(file)) {
      throw new Error('更新清单格式不正确')
    }
    return {
      version: version.replace(/^v/i, ''),
      file,
      size: Number.isSafeInteger(size) && size > 0 ? size : undefined,
      sha256: SHA256_HEX.test(sha256) ? sha256 : undefined,
    }
  }
  const legacy = await fetchReleaseJson(baseUrl, LEGACY_MANIFEST)
  const version = String(legacy?.version ?? '')
  if (!legacy || !SAFE_VERSION.test(version)) {
    throw new Error('最新发布中没有可用的更新清单')
  }
  return { version: version.replace(/^v/i, ''), file: DEFAULT_INSTALLER_FILE }
}

function installerPathFor(version: string) {
  return join(UPDATE_DIR, `声屿-Setup-${version}.exe`)
}

function sha256OfFile(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Reuse an installer downloaded earlier for the same release. */
function cachedInstallerFor(remote: RemoteInstaller) {
  const path = installerPathFor(remote.version)
  try {
    if (!existsSync(path)) return null
    const size = statSync(path).size
    if (size <= 0 || (remote.size && size !== remote.size)) return null
    if (remote.sha256 && sha256OfFile(path) !== remote.sha256) return null
    return path
  } catch {
    return null
  }
}

/** Drop installers and partial downloads that do not belong to `keep`. */
function cleanupInstallers(keep?: string) {
  try {
    if (!existsSync(UPDATE_DIR)) return
    for (const name of readdirSync(UPDATE_DIR)) {
      const path = join(UPDATE_DIR, name)
      if (path === keep) continue
      if (name.endsWith('.exe') || name.endsWith('.partial')) {
        rmSync(path, { force: true })
      }
    }
  } catch {
    // Best effort; a locked file is retried on the next download.
  }
}

function checkForInstallerUpdate(): Promise<void> {
  if (updateCheckInFlight) return updateCheckInFlight
  if (
    updateState.phase === 'downloading' ||
    updateState.phase === 'verifying' ||
    updateState.phase === 'installing'
  ) {
    return Promise.resolve()
  }
  const operation = (async () => {
    setUpdateState({ phase: 'checking', error: '' })
    try {
      const local = getLocalUpdateInfo()
      const reason = updateUnavailableReason(local)
      if (reason) throw new Error(reason)
      const remote = await resolveRemoteInstaller(local.baseUrl, local.identifier)
      if (!isNewerRelease(remote.version, local.version)) {
        cleanupInstallers()
        setUpdateState({
          phase: 'up-to-date',
          remote,
          installerPath: null,
          downloadedBytes: 0,
          totalBytes: 0,
          checkedAt: Date.now(),
        })
        return
      }
      const cached = cachedInstallerFor(remote)
      const cachedSize = cached ? statSync(cached).size : 0
      setUpdateState({
        phase: cached ? 'ready' : 'available',
        remote,
        installerPath: cached,
        downloadedBytes: cachedSize,
        totalBytes: cachedSize || remote.size || 0,
        checkedAt: Date.now(),
      })
    } catch (error) {
      setUpdateState({
        phase: 'error',
        error: `检查更新失败：${errorText(error)}`,
        checkedAt: Date.now(),
      })
    }
  })()
  updateCheckInFlight = operation.finally(() => {
    updateCheckInFlight = null
  })
  return updateCheckInFlight
}

function downloadInstallerUpdate(): Promise<void> {
  if (updateDownloadInFlight) return updateDownloadInFlight
  const remote = updateState.remote
  if (
    !remote ||
    (updateState.phase !== 'available' && updateState.phase !== 'error')
  ) {
    return Promise.resolve()
  }
  const operation = (async () => {
    const target = installerPathFor(remote.version)
    const partial = `${target}.partial`
    let fd: number | null = null
    const controller = new AbortController()
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_TIMEOUT_MS)
    }
    setUpdateState({
      phase: 'downloading',
      error: '',
      installerPath: null,
      downloadedBytes: 0,
      totalBytes: remote.size ?? 0,
    })
    try {
      const local = getLocalUpdateInfo()
      if (!isNewerRelease(remote.version, local.version)) {
        throw new Error('已是最新版本，无需下载')
      }
      mkdirSync(UPDATE_DIR, { recursive: true })
      cleanupInstallers()
      armIdleTimer()
      const response = await fetch(releaseAssetUrl(local.baseUrl, remote.file), {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30 * 60_000),
        ]),
      })
      if (response.status === 404) {
        throw new Error('最新发布中没有安装包，请稍后再试')
      }
      if (!response.ok || !response.body) {
        throw new Error(`安装包下载失败（HTTP ${response.status}）`)
      }
      const headerLength = Number(response.headers.get('content-length'))
      const totalBytes =
        Number.isSafeInteger(headerLength) && headerLength > 0
          ? headerLength
          : remote.size ?? 0
      setUpdateState({ totalBytes })

      const hash = createHash('sha256')
      const reader = response.body.getReader()
      let written = 0
      let header = ''
      fd = openSync(partial, 'w')
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        armIdleTimer()
        if (!value?.byteLength) continue
        if (written === 0) {
          header = String.fromCharCode(value[0] ?? 0, value[1] ?? 0)
        }
        writeSync(fd, value)
        hash.update(value)
        written += value.byteLength
        updateState = {
          ...updateState,
          downloadedBytes: written,
          updatedAt: Date.now(),
        }
      }
      closeSync(fd)
      fd = null

      setUpdateState({ phase: 'verifying' })
      if (written <= 0 || header !== 'MZ') {
        throw new Error('下载的文件不是有效的安装程序')
      }
      if ((remote.size && written !== remote.size) || (totalBytes && written !== totalBytes)) {
        throw new Error('安装包下载不完整，请重试')
      }
      if (remote.sha256 && hash.digest('hex') !== remote.sha256) {
        throw new Error('安装包校验失败（SHA-256 不一致），请重试')
      }
      rmSync(target, { force: true })
      renameSync(partial, target)
      setUpdateState({
        phase: 'ready',
        installerPath: target,
        downloadedBytes: written,
        totalBytes: written,
      })
    } catch (error) {
      setUpdateState({
        phase: 'error',
        error: `下载更新失败：${
          controller.signal.aborted
            ? '超过 60 秒没有收到数据，请检查网络或代理设置'
            : errorText(error)
        }`,
      })
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
      if (fd !== null) {
        try {
          closeSync(fd)
        } catch {}
      }
      rmSync(partial, { force: true })
    }
  })()
  updateDownloadInFlight = operation.finally(() => {
    updateDownloadInFlight = null
  })
  return updateDownloadInFlight
}

/**
 * Start the installer outside this process tree, then quit so it can replace
 * our files. The process is created through WMI because children of the app
 * may be torn down together with it (Electrobun's own updater hands off via
 * Task Scheduler for the same reason).
 */
async function launchInstallerUpdate() {
  const path = updateState.installerPath
  const remote = updateState.remote
  if (updateState.phase !== 'ready' || !path || !remote || !existsSync(path)) {
    throw new Error('安装包尚未下载完成')
  }
  const local = getLocalUpdateInfo()
  if (!isNewerRelease(remote.version, local.version)) {
    throw new Error('已是最新版本，无需安装')
  }
  setUpdateState({ phase: 'installing', error: '' })
  try {
    const logPath = join(UPDATE_DIR, 'install.log')
    // /SILENT: progress window only; the installer reuses the previous install
    // directory (UsePreviousAppDir) and relaunches the app when /RELAUNCH=1.
    const commandLine = [
      `"${path}"`,
      '/SILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      '/CLOSEAPPLICATIONS',
      '/RELAUNCH=1',
      `"/LOG=${logPath}"`,
    ].join(' ')
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${commandLine.replaceAll("'", "''")}' }`,
      'Write-Output ("{0} {1}" -f $r.ReturnValue, $r.ProcessId)',
    ].join('; ')
    const child = Bun.spawn(
      [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { stdout: 'pipe', stderr: 'pipe', windowsHide: true },
    )
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    const [returnValue] = stdout.trim().split(/\s+/)
    if (exitCode !== 0 || returnValue !== '0') {
      throw new Error(
        stderr.trim() || `无法启动安装程序（返回值 ${returnValue || exitCode}）`,
      )
    }
  } catch (error) {
    setUpdateState({ phase: 'ready', error: `启动安装程序失败：${errorText(error)}` })
    throw error
  }
  // Let the HTTP response flush, then quit so the installer can replace files.
  setTimeout(() => Utils.quit(), 400)
}

if (updatesSupported()) {
  // Prime the result while the user is still opening the app.
  setTimeout(() => {
    void (async () => {
      try {
        const local = getLocalUpdateInfo()
        if (updateUnavailableReason(local)) return
        await checkForInstallerUpdate()
      } catch {
        // Offline startup or a missing release is non-fatal.
      }
    })()
  }, 2500)
}

async function updateSnapshot() {
  const packaged = BuildConfig.getSync().isPackaged
  const base = {
    phase: updateState.phase,
    remote: updateState.remote,
    downloadedBytes: updateState.downloadedBytes,
    totalBytes: updateState.totalBytes,
    error: updateState.error,
    checkedAt: updateState.checkedAt,
    updatedAt: updateState.updatedAt,
  }
  if (!packaged) {
    return {
      ...base,
      supported: false,
      packaged: false,
      reason: 'dev',
      local: null,
      newerVersion: false,
    }
  }
  try {
    const info = getLocalUpdateInfo()
    const reason =
      process.platform !== 'win32'
        ? '当前平台暂不支持在线更新'
        : updateUnavailableReason(info)
    return {
      ...base,
      supported: !reason,
      packaged: true,
      reason: reason || undefined,
      local: { version: info.version, channel: info.channel },
      newerVersion: isNewerRelease(updateState.remote?.version, info.version),
    }
  } catch (error) {
    return {
      ...base,
      supported: false,
      packaged: true,
      reason: errorText(error),
      local: null,
      newerVersion: false,
    }
  }
}

/**
 * Record a startup milestone in both the console and `startup.log`. The
 * packaged app has no visible console, so the log is the only way to check
 * whether an optimisation actually moved the needle.
 */
function markStartup(label: string) {
  const line = `${new Date().toISOString()} ${label} +${Date.now() - STARTED_AT}ms`
  console.log(`[startup] ${line}`)
  try {
    mkdirSync(APP_DATA_DIR, { recursive: true })
    appendFileSync(STARTUP_LOG, `${line}\n`)
  } catch {
    // Diagnostics must never break startup.
  }
}

/* --------------------------- developer tooling --------------------------- */

const DEVTOOLS_POLICY_FILE = join(APP_DATA_DIR, 'devtools.json')

/** Packaged builds always disable DevTools; dev builds use the saved policy. */
function readDevToolsDisabled() {
  // Never let a dev-era devtools.json turn DevTools back on in a release build.
  if (BuildConfig.getSync().isPackaged) return true
  try {
    const parsed = JSON.parse(readFileSync(DEVTOOLS_POLICY_FILE, 'utf8')) as {
      disabled?: boolean
    }
    return parsed.disabled !== false
  } catch {
    return false
  }
}

function persistDevToolsDisabled(disabled: boolean) {
  mkdirSync(APP_DATA_DIR, { recursive: true })
  writeFileSync(DEVTOOLS_POLICY_FILE, JSON.stringify({ disabled }), 'utf8')
}

// WebView2 reads this before creating its environment. The renderer also
// blocks the shortcuts and context menu as a fallback (see AppShell).
if (process.platform === 'win32' && readDevToolsDisabled()) {
  const existing = process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS?.trim()
  process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = existing
    ? `${existing} --disable-dev-tools`
    : '--disable-dev-tools'
  console.log('[desktop] WebView2 developer tools disabled for this launch')
}

/* -------------------------- phone remote control -------------------------- */

const REMOTE_CONTROL_FILE = join(APP_DATA_DIR, 'remote-control.json')
const REMOTE_PASSWORD_PATTERN = /^.{4,64}$/s
/**
 * Per-launch secret shared only with the API child. Only this process can
 * turn LAN remote control on or read the pairing key; a web page in a local
 * browser can reach 127.0.0.1 but never learns this value.
 */
const REMOTE_ADMIN_SECRET = crypto.randomUUID()

interface RemoteControlConfig {
  enabled: boolean
  password: string
}

/** Short, typeable password shown in Settings; avoids ambiguous characters. */
function newRemotePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  return Array.from(
    crypto.getRandomValues(new Uint8Array(8)),
    (value) => alphabet[value % alphabet.length],
  ).join('')
}

function persistRemoteControl(config: RemoteControlConfig) {
  mkdirSync(APP_DATA_DIR, { recursive: true })
  writeFileSync(REMOTE_CONTROL_FILE, JSON.stringify(config), 'utf8')
}

/** Off by default. The password survives restarts so phones can reconnect. */
function readRemoteControl(): RemoteControlConfig {
  try {
    const parsed = JSON.parse(
      readFileSync(REMOTE_CONTROL_FILE, 'utf8'),
    ) as Partial<RemoteControlConfig>
    if (
      typeof parsed.password === 'string' &&
      REMOTE_PASSWORD_PATTERN.test(parsed.password)
    ) {
      return { enabled: parsed.enabled === true, password: parsed.password }
    }
  } catch {
    // Missing or corrupt: start from a fresh, disabled config.
  }
  const config: RemoteControlConfig = {
    enabled: false,
    password: newRemotePassword(),
  }
  try {
    persistRemoteControl(config)
  } catch {
    // Retried on the next read.
  }
  return config
}

function remoteAdminFetch(path: string, init?: RequestInit) {
  return fetch(`http://127.0.0.1:${API_PORT}/remote/api/${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-remote-admin': REMOTE_ADMIN_SECRET,
    },
    signal: AbortSignal.timeout(4000),
  })
}

async function remoteControlInfo() {
  const config = readRemoteControl()
  try {
    const response = await remoteAdminFetch('pairing')
    if (response.ok) {
      const info = (await response.json()) as Record<string, unknown>
      return {
        ...info,
        enabled: config.enabled,
        password: config.password,
        apiReady: true,
      }
    }
  } catch {
    // The API child is still booting or restarting.
  }
  return {
    enabled: config.enabled,
    password: config.password,
    apiReady: false,
    listening: false,
    urls: [],
  }
}

/** Renderer <-> main-process bridge (downloads, window controls, lyrics). */
const BRIDGE_PORT = 13002

if (!acquireInstanceLock(APP_DATA_DIR)) {
  // A pinned taskbar icon launches a second process when the main window is
  // hidden to the tray (there is no taskbar button to click). Ask the running
  // instance to reveal its window, then exit; otherwise the click does nothing.
  console.log('[desktop] another instance is already running, activating it')
  void (async () => {
    // The first instance may still be bringing its bridge up; retry briefly.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/activate`, {
          method: 'POST',
          signal: AbortSignal.timeout(500),
        })
        if (response.ok) return
      } catch {
        // Bridge not ready yet; wait and retry.
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  })().finally(() => process.exit(0))
}

process.on('exit', () => releaseInstanceLock(APP_DATA_DIR))

// A single stray rejection (native bridge hiccup, closed window handle) must not
// tear down the whole desktop app and interrupt playback.
process.on('uncaughtException', (error) => {
  console.error('[desktop] uncaught exception:', error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[desktop] unhandled rejection:', reason)
})

const API_PORT = Number(process.env.QIMIAO_API_PORT || 13000)
const API_READY_URL = `http://127.0.0.1:${API_PORT}/ping`

/** Packaged: copied next to this bundle. Dev: the generated file in server/. */
function resolveApiScript() {
  const candidates = [
    join(import.meta.dir, 'api.cjs'),
    join(process.cwd(), 'server/desktop-api.bundle.cjs'),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

/** Resolve the packaged Bun runtime, falling back to the current executable. */
function resolveBunExecutable() {
  const candidates = [
    join(import.meta.dir, '..', '..', 'bin', 'bun.exe'),
    join(import.meta.dir, '..', '..', 'bin', 'bun'),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? process.execPath
}

let apiProcess: ReturnType<typeof Bun.spawn> | null = null
let apiStarted = false
let apiRestartTimer: ReturnType<typeof setTimeout> | null = null
let apiRestartAttempts = 0
let quitting = false

/**
 * Run the 12 MB API bundle in a child Bun process. Parsing it in this process
 * would block the thread that also serves views:// assets, so the child boots
 * in parallel while the renderer retries its first requests.
 */
function startApiServer() {
  if (apiStarted) return
  apiStarted = true
  const script = resolveApiScript()
  if (!script) {
    console.error('[desktop] bundled API script not found')
    apiStarted = false
    return
  }
  const remote = readRemoteControl()
  try {
    apiProcess = Bun.spawn([resolveBunExecutable(), script], {
      env: {
        ...process.env,
        QIMIAO_API_PORT: String(API_PORT),
        // The API itself only listens on loopback. LAN remote control opens a
        // separate listener (QIMIAO_REMOTE_PORT, default 13003) only after the
        // user turns it on, and that listener serves nothing but /remote to
        // other devices. A restarted child re-reads the saved config here.
        QIMIAO_API_HOST: process.env.QIMIAO_API_HOST || '127.0.0.1',
        QIMIAO_REMOTE_ONLY: process.env.QIMIAO_REMOTE_ONLY || '1',
        QIMIAO_REMOTE_ADMIN: REMOTE_ADMIN_SECRET,
        QIMIAO_REMOTE_ENABLED: remote.enabled ? '1' : '0',
        QIMIAO_REMOTE_PASSWORD: remote.password,
        QIMIAO_API_PARENT_PID: String(process.pid),
        // Never derive user data from the API child's working directory. Dev
        // rebuilds replace build/dev-*/bin, which used to wipe playlists.
        QIMIAO_DATA_DIR: join(APP_DATA_DIR, 'local-data'),
        QIMIAO_INSTALL_DIR: join(import.meta.dir, '..'),
      },
      stdout: 'inherit',
      stderr: 'inherit',
    })
    markStartup('api-child-spawned')
    console.log(`[desktop] API child started (pid ${apiProcess.pid})`)
  } catch (error) {
    console.error('[desktop] failed to start API child:', error)
    apiStarted = false
    return
  }
  void apiProcess.exited.then((code) => {
    apiProcess = null
    apiStarted = false
    console.error(`[desktop] API child exited with code ${code}`)
    if (quitting || apiRestartAttempts >= 5) return
    // The child can lose a startup race with an old API still holding 13000.
    // Retry instead of leaving the window alive with no backend forever.
    apiRestartAttempts += 1
    const delay = Math.min(1000 * apiRestartAttempts, 5000)
    console.error(`[desktop] restarting API child in ${delay}ms`)
    apiRestartTimer = setTimeout(() => {
      apiRestartTimer = null
      startApiServer()
    }, delay)
  })
  // The renderer already retries; this only records readiness in startup.log.
  void (async () => {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      try {
        const response = await fetch(API_READY_URL)
        if (response.ok) {
          apiRestartAttempts = 0
          markStartup('api-ready')
          return
        }
      } catch {
        // not listening yet
      }
      await Bun.sleep(120)
    }
  })()
}

function stopApiServer() {
  quitting = true
  if (apiRestartTimer) {
    clearTimeout(apiRestartTimer)
    apiRestartTimer = null
  }
  if (!apiProcess) return
  try {
    apiProcess.kill()
  } catch {
    // already gone
  }
  apiProcess = null
}

process.on('exit', stopApiServer)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopApiServer()
    process.exit(0)
  })
}

/**
 * Dev runs point the window at Vite so renderer edits hot-reload; packaged
 * builds keep loading the bundled views.
 */
function bundledViewUrl() {
  return `views://mainview/index.html?bridgeToken=${encodeURIComponent(BRIDGE_TOKEN)}`
}

function mainViewUrl() {
  const query = `bridgeToken=${encodeURIComponent(BRIDGE_TOKEN)}`
  const devUrl = process.env.QIMIAO_DEV_URL?.trim()
  if (devUrl) return `${devUrl.replace(/\/+$/, '')}/?${query}`
  return bundledViewUrl()
}

/**
 * A dev build normally loads Vite. If that process was stopped while the app
 * stayed open, a reload would otherwise land on Chromium's "page unavailable"
 * error. Fall back to the bundled views build so the player remains usable.
 */
function ensureDevRendererAvailable(
  win: BrowserWindow,
  url: string,
) {
  if (!url.startsWith('http://') && !url.startsWith('https://')) return
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3_000)
  void fetch(url, { method: 'HEAD', signal: controller.signal })
    .then((response) => {
      if (response.ok) return
      throw new Error(`status ${response.status}`)
    })
    .catch(() => {
      markStartup('dev-url-unreachable fallback to bundled views')
      try {
        win.webview.loadURL(bundledViewUrl())
      } catch (error) {
        console.error('[desktop] failed to load bundled views fallback:', error)
      }
    })
    .finally(() => clearTimeout(timer))
}

/** Reveals the current window; replaced whenever a window is created. */
let revealCurrentWindow: (() => void) | null = null

function revealMainWindow() {
  revealCurrentWindow?.()
}

function createMainWindow() {
  const window = new BrowserWindow({
    title: '声屿',
    url: mainViewUrl(),
    // The renderer draws its own title bar (drag region + window buttons).
    // `hiddenInset` keeps the native resize hit-test without a caption, so the
    // client area can stay flush with the window and still expose edge resizing.
    titleBarStyle: 'hiddenInset',
    // Created hidden so the first visible frame is the inline boot shell from
    // index.html, never the white native WebView surface.
    hidden: true,
    frame: {
      width: 1350,
      height: 850,
      x: 80,
      y: 60,
    },
  })

  let revealed = false
  const reveal = () => {
    if (revealed) return
    revealed = true
    try {
      window.show()
      window.activate()
      markStartup('window-shown')
    } catch (error) {
      console.error('[desktop] failed to reveal the main window:', error)
    }
  }
  revealCurrentWindow = reveal
  // The document is parsed: the inline background/skeleton is ready to paint.
  window.on('dom-ready', (event) => {
    const url = (event as { data?: { detail?: string } })?.data?.detail ?? ''
    // BrowserWindow may emit dom-ready for its initial about:blank first.
    if (!url || url === 'about:blank') return
    // Re-sync auxiliary-window visibility after a renderer reload.
    broadcastAuxWindows()
    void ensureDevRendererAvailable(window, url)
    setTimeout(reveal, 40)
  })
  // Safety net: never leave a hidden window if dom-ready is missed.
  setTimeout(reveal, 2500)

  // Closing the titlebar hides the window to the tray: music keeps playing and
  // the app can be quit explicitly from the tray menu.
  window.on('will-close', (event) => {
    const closeEvent = event as ElectrobunEvent<{ id: number }, { allow: boolean }>
    try {
      console.log('[desktop] will-close fired, hiding to tray')
      closeEvent.response = { allow: false }
      window.hide()
    } catch (error) {
      // A destroyed handle cannot be hidden; allow the close so the tray can
      // recreate the window instead of throwing out of the event handler.
      console.error('[desktop] failed to hide the main window:', error)
      closeEvent.response = { allow: true }
    }
  })

  applyWindowIcon()
  enableNativeWindowControls('声屿')
  return window
}

let mainWindow: BrowserWindow | null = null
try {
  mainWindow = createMainWindow()
  markStartup('window-created')
} catch (error) {
  // Keep the process (and tray) alive; the tray can retry window creation.
  console.error('[desktop] failed to create the main window:', error)
}
// Do not resume audio blindly after a long system sleep. The Bun timer stops
// while Windows suspends, so an unusually large gap identifies a resume.
let lastMainProcessTick = Date.now()
setInterval(() => {
  const now = Date.now()
  const gap = now - lastMainProcessTick
  lastMainProcessTick = now
  if (gap < 90_000) return
  markStartup(`resume-after-sleep gap=${gap}ms pause-audio`)
  try {
    mainWindow?.webview.executeJavascript(
      "window.__qimiaoDesktopCommand&&window.__qimiaoDesktopCommand('pause')",
    )
  } catch (error) {
    console.warn('[desktop] failed to pause after resume:', error)
  }
}, 10_000)
// The API runs in its own Bun process, so spawn it right away: it no longer
// competes with the WebView for the main thread.
startApiServer()

function showMainWindow() {
  try {
    if (!mainWindow) {
      mainWindow = createMainWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.unminimize()
    mainWindow.show()
    mainWindow.activate()
  } catch (error) {
    console.error('[desktop] failed to show the main window:', error)
    try {
      mainWindow?.close()
    } catch {
      // already destroyed
    }
    mainWindow = null
    try {
      mainWindow = createMainWindow()
    } catch (recreateError) {
      console.error('[desktop] failed to recreate the main window:', recreateError)
    }
  }
}

if (process.platform === 'win32') {
  // Electrobun's Windows tray opens its menu on left click. A tiny WinForms
  // helper gives the expected behavior instead: left click shows the window,
  // right click opens the menu with the quit action.
  const script = join(import.meta.dir, '..', 'tray.ps1')
  const icon = join(import.meta.dir, '..', 'app-icon.ico')
  if (existsSync(script)) {
    // Spawning PowerShell costs a burst of CPU; give the first paint a head
    // start instead of competing with the WebView for it.
    setTimeout(() => {
      try {
        Bun.spawn(
          [
            'powershell.exe',
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle',
            'Hidden',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            script,
            String(process.pid),
            '声屿',
            icon,
            String(BRIDGE_PORT),
            BRIDGE_TOKEN,
          ],
          { stdout: 'ignore', stderr: 'ignore', windowsHide: true },
        )
        console.log('[desktop] tray helper started')
      } catch (error) {
        console.error('[desktop] failed to start tray helper:', error)
      }
    }, 1200)
  }
} else {
  const isMac = process.platform === 'darwin'
  const trayImage = [
    join(import.meta.dir, '..', isMac ? 'tray-icon-template.png' : 'tray-icon.png'),
    join(import.meta.dir, '..', 'app-icon.ico'),
  ].find((candidate) => existsSync(candidate))

  const tray = new Tray({
    title: '声屿',
    image: trayImage ?? '',
    // macOS menu-bar symbols are template images: AppKit supplies the light /
    // dark tint. Windows and Linux keep the coloured icon.
    template: isMac,
    width: 16,
    height: 16,
  })

  tray.setMenu([
    { type: 'normal', label: '播放 / 暂停', action: 'play-pause' },
    { type: 'normal', label: '上一首', action: 'previous' },
    { type: 'normal', label: '下一首', action: 'next' },
    { type: 'divider' },
    { type: 'normal', label: '桌面歌词', action: 'lyrics' },
    { type: 'normal', label: '迷你播放器', action: 'mini' },
    { type: 'divider' },
    { type: 'normal', label: '显示主窗口', action: 'show-main' },
    { type: 'normal', label: '重新加载界面', action: 'reload-main' },
    { type: 'normal', label: '退出声屿', action: 'quit' },
  ])

  tray.on('tray-clicked', (event) => {
    const action = (event as { data?: { action?: string } } | undefined)?.data?.action
    if (action === 'quit') {
      tray.remove()
      Utils.quit()
      return
    }
    if (!action) {
      showMainWindow()
      return
    }
    applyCommand(action)
  })
}

// If the window is destroyed anyway, keep the tray alive and recreate it on demand.
app.on('close', (payload) => {
  const id = (payload as { id?: number } | undefined)?.id
  if (id && mainWindow?.id === id) mainWindow = null
  if (id && lyricsWindow?.id === id) lyricsWindow = null
  if (id && miniWindow?.id === id) miniWindow = null
  broadcastAuxWindows()
})

/* ------------------------------ desktop lyrics ---------------------------- */

/**
 * A second, transparent and frameless window that floats above other apps and
 * renders nothing but the current lyric. Its page is served by the local bridge
 * (`/lyrics`); the main renderer pushes lyric/progress snapshots to
 * `/lyrics-state`, and the page polls them back.
 */
/**
 * Auxiliary windows must not create taskbar buttons or Alt-Tab entries.
 * Electrobun exposes no skipTaskbar option, so flip WS_EX_TOOLWINDOW on the
 * native HWND through a tiny PowerShell helper (same pattern as the tray).
 */
/**
 * Electrobun's hiddenInset title bar drops WS_MINIMIZEBOX on Windows. Restore
 * the native style bits so the taskbar button and window.minimize() work while
 * keeping the custom title bar.
 */
function enableNativeWindowControls(title: string) {
  if (process.platform !== 'win32') return
  const script = [
    join(import.meta.dir, '..', 'window-controls.ps1'),
    join(process.cwd(), 'assets/window-controls.ps1'),
  ].find((candidate) => existsSync(candidate))
  if (!script) return
  try {
    Bun.spawn(
      [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        title,
      ],
      { stdout: 'ignore', stderr: 'ignore', windowsHide: true },
    )
  } catch (error) {
    console.warn('[desktop] failed to restore native window controls:', error)
  }
}

function hideAuxiliaryFromTaskbar(title: string) {
  if (process.platform !== 'win32') return
  const script = join(import.meta.dir, '..', 'hide-taskbar.ps1')
  if (!existsSync(script)) return
  try {
    Bun.spawn(
      [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        title,
      ],
      { stdout: 'ignore', stderr: 'ignore', windowsHide: true },
    )
  } catch (error) {
    console.warn('[desktop] failed to hide window from taskbar:', error)
  }
}

const LYRICS_SHORTCUT = 'CommandOrControl+Shift+L'
const LYRICS_WINDOW_FILE = join(APP_DATA_DIR, 'lyrics-window.json')
const LYRICS_WINDOW_SIZE = { width: 960, height: 200 }
const LYRICS_WINDOW_MARGIN = 96

let lyricsWindow: BrowserWindow | null = null
let lyricsMoveTimer: ReturnType<typeof setTimeout> | null = null
/** Latest snapshot posted by the main window; polled by the HUD page. */
let lyricsState: Record<string, unknown> | null = null

function readLyricsPosition() {
  try {
    const parsed = JSON.parse(readFileSync(LYRICS_WINDOW_FILE, 'utf8')) as {
      x?: number
      y?: number
    }
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return { x: parsed.x, y: parsed.y }
    }
  } catch {
    // no saved position yet
  }
  return null
}

/** Persisted on drag end so the HUD returns to the same spot next launch. */
function persistLyricsPosition() {
  if (!lyricsWindow) return
  try {
    const { x, y } = lyricsWindow.getFrame()
    mkdirSync(APP_DATA_DIR, { recursive: true })
    writeFileSync(LYRICS_WINDOW_FILE, JSON.stringify({ x, y }), 'utf8')
  } catch {
    // Positioning is best effort.
  }
}

/** Native display queries can fail during startup; fall back to fixed coords. */
function primaryWorkArea() {
  try {
    const { workArea } = Screen.getPrimaryDisplay()
    if (workArea && workArea.width > 0 && workArea.height > 0) return workArea
  } catch (error) {
    console.warn('[desktop] failed to read the primary display:', error)
  }
  return null
}

function createLyricsWindow() {
  const workArea = primaryWorkArea()
  const width = workArea
    ? Math.min(LYRICS_WINDOW_SIZE.width, Math.max(420, workArea.width - 80))
    : LYRICS_WINDOW_SIZE.width
  const height = LYRICS_WINDOW_SIZE.height
  const saved = readLyricsPosition()
  const defaultX = workArea
    ? Math.round(workArea.x + (workArea.width - width) / 2)
    : 120
  const defaultY = workArea
    ? Math.round(workArea.y + workArea.height - height - LYRICS_WINDOW_MARGIN)
    : 120
  // A saved spot may belong to a monitor that is no longer connected; keep a
  // sliver of the window on screen so the shortcut can always bring it back.
  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), max)
  const x = workArea
    ? clamp(saved?.x ?? defaultX, workArea.x - width + 120, workArea.x + workArea.width - 120)
    : defaultX
  const y = workArea
    ? clamp(saved?.y ?? defaultY, workArea.y, workArea.y + workArea.height - 60)
    : defaultY
  const win = new BrowserWindow({
    title: '桌面歌词',
    // A plain page from the local bridge is far more reliable in a secondary
    // window than loading the SPA through `views://`.
    url: `http://127.0.0.1:${BRIDGE_PORT}/lyrics?token=${encodeURIComponent(BRIDGE_TOKEN)}`,
    frame: { width, height, x, y },
    // Transparent + frameless: the page draws a translucent glass plaque.
    // `hidden` (WS_POPUP) instead of `hiddenInset`: since Electrobun 2.0.8 the
    // latter adds WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX and transparent
    // windows use WS_EX_NOREDIRECTIONBITMAP, so DWM started painting a native
    // close button and a 1px frame border over this overlay.
    titleBarStyle: 'hidden',
    transparent: true,
    activate: false,
  })
  hideAuxiliaryFromTaskbar('桌面歌词')
  win.setAlwaysOnTop(true)
  win.setVisibleOnAllWorkspaces(true)
  // `move` fires continuously while dragging; only persist the final position.
  win.on('move', () => {
    if (lyricsMoveTimer) clearTimeout(lyricsMoveTimer)
    lyricsMoveTimer = setTimeout(() => {
      lyricsMoveTimer = null
      persistLyricsPosition()
    }, 500)
  })
  return win
}

function ensureLyricsWindow() {
  if (!lyricsWindow) lyricsWindow = createLyricsWindow()
  return lyricsWindow
}

function lyricsWindowVisible() {
  if (!lyricsWindow) return false
  try {
    return lyricsWindow.isVisible()
  } catch {
    lyricsWindow = null
    return false
  }
}

function showLyricsWindow() {
  // A destroyed window leaves a stale handle behind; retry once with a new one.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      ensureLyricsWindow().showInactive()
      broadcastAuxWindows()
      return true
    } catch (error) {
      lyricsWindow = null
      if (attempt === 1) console.error('[desktop] failed to show lyrics window:', error)
    }
  }
  return false
}

function hideLyricsWindow() {
  if (!lyricsWindow) return false
  try {
    lyricsWindow.hide()
  } catch {
    lyricsWindow = null
  }
  broadcastAuxWindows()
  return false
}

/** 'show' / 'hide' / 'toggle' → whether the HUD is visible afterwards. */
function applyLyricsAction(action: string | null) {
  if (action === 'hide') return hideLyricsWindow()
  if (action === 'show') return showLyricsWindow()
  return lyricsWindowVisible() ? hideLyricsWindow() : showLyricsWindow()
}

function registerShortcut(accelerator: string, handler: () => void) {
  try {
    if (GlobalShortcut.register(accelerator, handler)) return true
    console.warn(`[desktop] failed to register shortcut (${accelerator})`)
  } catch (error) {
    console.warn(`[desktop] shortcut registration threw (${accelerator}):`, error)
  }
  return false
}

registerShortcut(LYRICS_SHORTCUT, () => applyLyricsAction('toggle'))

/* ------------------------------- mini player ------------------------------- */

const MINI_WINDOW_SIZE = { width: 380, height: 140 }
let miniWindow: BrowserWindow | null = null

function createMiniWindow() {
  const workArea = primaryWorkArea()
  const { width, height } = MINI_WINDOW_SIZE
  const x = workArea ? Math.round(workArea.x + workArea.width - width - 24) : 120
  const y = workArea ? Math.round(workArea.y + workArea.height - height - 24) : 120
  const win = new BrowserWindow({
    title: '迷你播放器',
    url: `http://127.0.0.1:${BRIDGE_PORT}/mini?token=${encodeURIComponent(BRIDGE_TOKEN)}`,
    frame: { width, height, x, y },
    // Same reasoning as the lyrics window: a transparent overlay must be a
    // WS_POPUP, otherwise 2.0.8's hiddenInset chrome draws DWM caption/border.
    titleBarStyle: 'hidden',
    transparent: true,
    activate: false,
  })
  hideAuxiliaryFromTaskbar('迷你播放器')
  win.setAlwaysOnTop(true)
  win.setVisibleOnAllWorkspaces(true)
  return win
}

function miniWindowVisible() {
  if (!miniWindow) return false
  try {
    return miniWindow.isVisible()
  } catch {
    miniWindow = null
    return false
  }
}

function showMiniWindow() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (!miniWindow) miniWindow = createMiniWindow()
      miniWindow.showInactive()
      broadcastAuxWindows()
      return true
    } catch (error) {
      miniWindow = null
      if (attempt === 1) console.error('[desktop] failed to show mini player:', error)
    }
  }
  return false
}

function hideMiniWindow() {
  if (!miniWindow) return false
  try {
    miniWindow.hide()
  } catch {
    miniWindow = null
  }
  broadcastAuxWindows()
  return false
}

function applyMiniAction(action: string | null) {
  if (action === 'hide') return hideMiniWindow()
  if (action === 'show') return showMiniWindow()
  return miniWindowVisible() ? hideMiniWindow() : showMiniWindow()
}

function auxWindowsState() {
  return {
    lyrics: lyricsWindowVisible(),
    mini: miniWindowVisible(),
  }
}

function broadcastAuxWindows() {
  const detail = JSON.stringify(auxWindowsState())
  try {
    mainWindow?.webview.executeJavascript(
      `window.dispatchEvent(new CustomEvent('qimiao:aux-windows',{detail:${detail}}))`,
    )
  } catch (error) {
    console.warn('[desktop] failed to broadcast aux window state:', error)
  }
}

/* ---------------------------- renderer commands ---------------------------- */

/**
 * Native surfaces (tray, global shortcuts, mini player) drive playback by
 * injecting a call into the main window; the renderer exposes
 * `window.__qimiaoDesktopCommand` from lib/desktopCommands.ts.
 */
function sendRendererCommand(action: string, value?: number) {
  const argument =
    typeof value === 'number' && Number.isFinite(value) ? `,${value}` : ''
  try {
    mainWindow?.webview.executeJavascript(
      `window.__qimiaoDesktopCommand&&window.__qimiaoDesktopCommand(${JSON.stringify(action)}${argument})`,
    )
  } catch (error) {
    console.warn(`[desktop] failed to send command "${action}":`, error)
  }
}

function applyCommand(action: string | null, value?: number) {
  if (!action) return false
  if (action === 'lyrics') return applyLyricsAction('toggle')
  if (action === 'mini') return applyMiniAction('toggle')
  if (action === 'show-main') {
    showMainWindow()
    return true
  }
  if (action === 'reload-main') {
    // Explicit tray action only. Never reload automatically: doing so tears
    // down the audio element and interrupts playback.
    showMainWindow()
    const win = mainWindow
    if (!win) return false
    const url = win.webview.url || mainViewUrl()
    markStartup('manual-reload requested from tray')
    setTimeout(() => {
      try {
        win.webview.loadURL(url)
      } catch (error) {
        console.error('[desktop] failed to reload the renderer:', error)
      }
    }, 80)
    return true
  }
  if (action === 'seek') {
    sendRendererCommand(action, value)
    return true
  }
  if (
    action === 'play-pause' ||
    action === 'next' ||
    action === 'previous' ||
    action === 'like-current' ||
    action === 'volume-up' ||
    action === 'volume-down'
  ) {
    sendRendererCommand(action)
    return true
  }
  return false
}

const GLOBAL_COMMANDS: Array<[accelerator: string, action: string]> = [
  ['CommandOrControl+Alt+P', 'play-pause'],
  ['CommandOrControl+Alt+L', 'like-current'],
  ['CommandOrControl+Alt+Up', 'volume-up'],
  ['CommandOrControl+Alt+Down', 'volume-down'],
]

for (const [accelerator, action] of GLOBAL_COMMANDS) {
  registerShortcut(accelerator, () => sendRendererCommand(action))
}

process.on('exit', () => {
  for (const accelerator of [LYRICS_SHORTCUT, ...GLOBAL_COMMANDS.map(([key]) => key)]) {
    try {
      GlobalShortcut.unregister(accelerator)
    } catch {
      // The native layer may already be tearing down.
    }
  }
})

/* --------------------------- download directory --------------------------- */

const DOWNLOAD_DIR_FILE = join(APP_DATA_DIR, 'download-dir.json')
const DEFAULT_DOWNLOAD_DIR = join(homedir(), 'Downloads')
const DOWNLOAD_BRIDGE_PORT = BRIDGE_PORT

function readDownloadDir() {
  try {
    const parsed = JSON.parse(readFileSync(DOWNLOAD_DIR_FILE, 'utf8')) as { dir?: string }
    if (parsed.dir && existsSync(parsed.dir)) return parsed.dir
  } catch {
    // no saved setting yet
  }
  return DEFAULT_DOWNLOAD_DIR
}

let downloadDir = readDownloadDir()

function persistDownloadDir(dir: string) {
  downloadDir = dir
  mkdirSync(APP_DATA_DIR, { recursive: true })
  writeFileSync(DOWNLOAD_DIR_FILE, JSON.stringify({ dir }), 'utf8')
}

function uniqueDownloadPath(name: string) {
  const safe = name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'download.opus'
  let target = join(downloadDir, safe)
  if (!existsSync(target)) return target
  const dot = safe.lastIndexOf('.')
  const base = dot > 0 ? safe.slice(0, dot) : safe
  const ext = dot > 0 ? safe.slice(dot) : ''
  let index = 1
  do {
    target = join(downloadDir, `${base} (${index})${ext}`)
    index += 1
  } while (existsSync(target))
  return target
}

/* --------------------------- filesystem audio cache ------------------------ */

interface AudioCacheMeta {
  /** `${id}` for the official stream, `${id}@${source}` for a matched copy. */
  key: string
  id: number
  /** Provider module of this copy; undefined for the official stream. */
  source?: string
  name: string
  size: number
  createdAt: number
  artists?: string
  duration?: number
  bitrate?: number
  trialEnd?: number
  /** Song id whose lyrics match this copy (other editions differ). */
  lyricSongId?: number
  /** Original artwork URL; sidecar file name is `<id>.cover.<ext>`. */
  picUrl?: string
  /** Public page of a matched bilibili / YouTube stream. */
  webUrl?: string
  /** Human-readable filename stored in the cache directory. */
  file?: string
}

/** Cache identity for one (song, source) pair. */
function audioCacheKey(id: number, source?: string | null) {
  return source ? `${id}@${source}` : String(id)
}

const AUDIO_CACHE_DIR_FILE = join(APP_DATA_DIR, 'audio-cache-dir.json')
const DEFAULT_AUDIO_CACHE_DIR = join(APP_DATA_DIR, 'audio-cache')
const AUDIO_CACHE_INDEX = 'index.json'
/** Maps remote cover URLs to filenames stored next to the audio files. */
const AUDIO_CACHE_ASSET_INDEX = 'assets.json'
// The renderer enforces the user-configured MB limit after each write. Keep
// only a generous safety ceiling here so custom limits are not pre-empted.
const AUDIO_CACHE_MAX_ENTRIES = Number.MAX_SAFE_INTEGER
const AUDIO_CACHE_MAX_BYTES = 1024 * 1024 * 1024 * 1024

function readAudioCacheDir() {
  try {
    const parsed = JSON.parse(readFileSync(AUDIO_CACHE_DIR_FILE, 'utf8')) as {
      dir?: string
    }
    if (parsed.dir && existsSync(parsed.dir)) return parsed.dir
  } catch {
    // no saved setting yet
  }
  return DEFAULT_AUDIO_CACHE_DIR
}

let audioCacheDir = readAudioCacheDir()

function persistAudioCacheDir(dir: string) {
  audioCacheDir = dir
  mkdirSync(APP_DATA_DIR, { recursive: true })
  writeFileSync(AUDIO_CACHE_DIR_FILE, JSON.stringify({ dir }), 'utf8')
}

function audioCacheStem(name: string, id: number) {
  const safe = name
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  return (safe || `cached-song-${id}`).slice(0, 120)
}

function audioCachePath(item: AudioCacheMeta | number) {
  if (typeof item === 'number') {
    return join(audioCacheDir, `${item}.opus`)
  }
  const file = item.file
  if (
    file &&
    !file.includes('/') &&
    !file.includes('\\') &&
    !file.includes('..')
  ) {
    return join(audioCacheDir, file)
  }
  return join(audioCacheDir, `${item.id}.opus`)
}

function audioCacheFileFor(
  items: AudioCacheMeta[],
  id: number,
  name: string,
  keep?: string,
  key?: string,
  source?: string,
) {
  if (keep && !keep.includes('/') && !keep.includes('\\') && !keep.includes('..')) {
    return keep
  }
  const suffix = source
    ? ` [${source.replace(/[\\/:*?"<>|]/g, '_')}]`
    : ''
  const base = `${audioCacheStem(name, id)}${suffix}`
  const used = new Set(
    items
      .filter((item) => item.key !== key && item.file)
      .map((item) => item.file as string),
  )
  let candidate = `${base}.opus`
  let index = 1
  while (
    used.has(candidate) ||
    (existsSync(join(audioCacheDir, candidate)) &&
      candidate !== `${id}.opus`)
  ) {
    candidate = `${base} (${index}).opus`
    index += 1
  }
  return candidate
}

/** Rename legacy numeric files to their song names once. */
function syncAudioCacheFiles(items: AudioCacheMeta[]) {
  let changed = false
  for (const item of items) {
    if (item.file && existsSync(audioCachePath(item))) continue
    const legacy = join(audioCacheDir, `${item.id}.opus`)
    const file = audioCacheFileFor(
      items,
      item.id,
      item.name,
      item.file,
      item.key,
      item.source,
    )
    const target = join(audioCacheDir, file)
    try {
      // Only the official copy can own the legacy `<id>.opus` file.
      if (!item.source && existsSync(legacy) && legacy !== target) {
        renameSync(legacy, target)
      }
    } catch {
      // A stale index entry without a readable file is ignored below.
    }
    item.file = file
    changed = true
  }
  return changed
}

function readAudioCacheIndex(): AudioCacheMeta[] {
  try {
    const parsed = JSON.parse(
      readFileSync(join(audioCacheDir, AUDIO_CACHE_INDEX), 'utf8'),
    ) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is AudioCacheMeta =>
          Boolean(
            item &&
              typeof item === 'object' &&
              Number.isFinite(Number((item as AudioCacheMeta).id)) &&
              typeof (item as AudioCacheMeta).name === 'string',
          ),
      )
      // Entries written before multi-source caching have no key; derive it so
      // lookups work without rewriting the index on every read.
      .map((item) =>
        item.key
          ? item
          : { ...item, key: audioCacheKey(Number(item.id), item.source) },
      )
  } catch {
    return []
  }
}

function writeAudioCacheIndex(items: AudioCacheMeta[]) {
  mkdirSync(audioCacheDir, { recursive: true })
  writeFileSync(
    join(audioCacheDir, AUDIO_CACHE_INDEX),
    JSON.stringify(items),
    'utf8',
  )
}

function readAudioAssetIndex(): Record<string, string> {
  try {
    const parsed = JSON.parse(
      readFileSync(join(audioCacheDir, AUDIO_CACHE_ASSET_INDEX), 'utf8'),
    ) as unknown
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, string>)
      : {}
  } catch {
    return {}
  }
}

function writeAudioAssetIndex(index: Record<string, string>) {
  mkdirSync(audioCacheDir, { recursive: true })
  writeFileSync(
    join(audioCacheDir, AUDIO_CACHE_ASSET_INDEX),
    JSON.stringify(index),
    'utf8',
  )
}

function safeAssetExt(raw: string | null) {
  const ext = (raw || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '')
  return ext === 'jpeg' ? 'jpg' : ext.slice(0, 5) || 'jpg'
}

function assetContentType(ext: string) {
  return ext === 'png'
    ? 'image/png'
    : ext === 'webp'
      ? 'image/webp'
      : ext === 'gif'
        ? 'image/gif'
        : 'image/jpeg'
}

function coverAssetPath(name: string) {
  return join(audioCacheDir, name)
}

function lyricsAssetPath(id: number) {
  return join(audioCacheDir, `${id}.lyrics.json`)
}

function clearAudioCacheAssets() {
  const index = readAudioAssetIndex()
  for (const name of Object.values(index)) {
    if (!name.includes('/') && !name.includes('\\') && !name.includes('..')) {
      rmSync(coverAssetPath(name), { force: true })
    }
  }
  writeAudioAssetIndex({})
  try {
    for (const name of readdirSync(audioCacheDir)) {
      if (name.includes('.cover.') || name.endsWith('.lyrics.json')) {
        rmSync(join(audioCacheDir, name), { force: true })
      }
    }
  } catch {
    // Directory may not exist yet.
  }
}

// Existing numeric cache entries are renamed before the bridge starts serving.
try {
  const initialCache = readAudioCacheIndex()
  if (syncAudioCacheFiles(initialCache)) writeAudioCacheIndex(initialCache)
} catch {
  // A cache directory on a disconnected drive must not block startup.
}

function pruneAudioCache(items: AudioCacheMeta[]) {
  const sorted = [...items].sort((a, b) => a.createdAt - b.createdAt)
  let count = sorted.length
  let bytes = sorted.reduce((total, item) => total + (item.size || 0), 0)
  const removed: string[] = []
  for (const item of sorted) {
    if (count <= AUDIO_CACHE_MAX_ENTRIES && bytes <= AUDIO_CACHE_MAX_BYTES) {
      break
    }
    removed.push(item.key)
    count -= 1
    bytes -= item.size || 0
  }
  for (const item of sorted) {
    if (removed.includes(item.key)) {
      rmSync(audioCachePath(item), { force: true })
    }
  }
  return items.filter((item) => !removed.includes(item.key))
}

/* ------------------------------ window controls ----------------------------- */

/** Mirrors the real window state so the custom title bar can render correctly. */
function currentWindowState() {
  const win = mainWindow
  return {
    maximized: win?.isMaximized() ?? false,
    minimized: win?.isMinimized() ?? false,
    fullScreen: win?.isFullScreen() ?? false,
  }
}

/**
 * Applies a window action requested by the renderer's custom title bar.
 * Returns null when the action is unknown.
 */
function applyWindowAction(action: string | null) {
  const win = mainWindow
  if (!win) return null

  switch (action) {
    case 'minimize':
      win.minimize()
      return currentWindowState()
    case 'toggle-maximize':
      if (win.isMaximized()) win.unmaximize()
      else win.maximize()
      return currentWindowState()
    case 'close':
      // Same path as the native close button: `will-close` hides the window to
      // the tray so playback keeps running.
      win.requestClose()
      return currentWindowState()
    default:
      return null
  }
}

const DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/

function bridgeHeaders(request: Request) {
  const origin = request.headers.get('origin') ?? ''
  // Electrobun views use a custom scheme (sometimes surfaced as "null");
  // dev builds are served from localhost.
  const allowed =
    origin.startsWith('views://') || origin === 'null' || DEV_ORIGIN.test(origin)
  return {
    ...(allowed ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    // DELETE clears cached audio from the settings page; the preflight must
    // admit it or every browser-mode cache deletion fails CORS.
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Bridge-Token',
    'Access-Control-Allow-Private-Network': 'true',
  }
}

function isBridgeAuthorized(request: Request) {
  return request.headers.get('x-bridge-token') === BRIDGE_TOKEN
}

try {
  Bun.serve({
    hostname: '127.0.0.1',
    port: DOWNLOAD_BRIDGE_PORT,
    async fetch(request) {
      const url = new URL(request.url)
      const headers = bridgeHeaders(request)
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers })
      }
      // The HUD page itself is a navigation request and cannot carry the header;
      // it holds no data and fetches state with the token from its query string.
      if (url.pathname === '/lyrics' && request.method === 'GET') {
        return new Response(LYRICS_WINDOW_HTML, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }
      if (url.pathname === '/mini' && request.method === 'GET') {
        return new Response(MINI_PLAYER_HTML, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }
      // Local, unauthenticated activation endpoint used by a second launch
      // (pinned taskbar icon) to reveal the already-running window. It exposes
      // no data and is bound to 127.0.0.1.
      if (url.pathname === '/activate' && request.method === 'POST') {
        // Taskbar semantics: a visible window toggles to minimized; a hidden
        // or minimized one is restored. Windows usually handles this itself,
        // but a pinned shortcut with no taskbar button launches this process.
        if (
          mainWindow &&
          mainWindow.isVisible() &&
          !mainWindow.isMinimized()
        ) {
          mainWindow.minimize()
        } else {
          showMainWindow()
        }
        return Response.json({ ok: true }, { headers })
      }
      if (!isBridgeAuthorized(request)) {
        return new Response('Unauthorized', { status: 401, headers })
      }
      try {
        if (url.pathname === '/startup-report' && request.method === 'POST') {
          const body = (await request.json().catch(() => null)) as {
            paint?: number
            secure?: boolean
            audioEncoder?: string
          } | null
          markStartup(
            `renderer-first-paint webview=${Math.round(Number(body?.paint ?? 0))}ms secure=${body?.secure === true} audioEncoder=${body?.audioEncoder ?? 'unknown'}`,
          )
          // Extra trigger: if the native dom-ready event was missed, the first
          // renderer report also reveals the hidden window.
          revealMainWindow()
          return Response.json({ ok: true }, { headers })
        }
        if (url.pathname === '/log' && request.method === 'POST') {
          const message = (await request.text()).slice(0, 500)
          markStartup(`renderer: ${message}`)
          return Response.json({ ok: true }, { headers })
        }
        if (url.pathname === '/remote-control' && request.method === 'GET') {
          return Response.json(await remoteControlInfo(), { headers })
        }
        if (url.pathname === '/remote-control' && request.method === 'POST') {
          const body = (await request.json().catch(() => null)) as {
            enabled?: unknown
            password?: unknown
          } | null
          const current = readRemoteControl()
          const next: RemoteControlConfig = {
            enabled:
              typeof body?.enabled === 'boolean' ? body.enabled : current.enabled,
            password:
              typeof body?.password === 'string' &&
              REMOTE_PASSWORD_PATTERN.test(body.password)
                ? body.password
                : current.password,
          }
          persistRemoteControl(next)
          await remoteAdminFetch('config', {
            method: 'POST',
            body: JSON.stringify(next),
          }).catch(() => undefined)
          // Give the LAN listener a moment to bind before reporting its state.
          if (next.enabled) await Bun.sleep(150)
          return Response.json(await remoteControlInfo(), { headers })
        }
        if (url.pathname === '/devtools-policy' && request.method === 'GET') {
          return Response.json({ disabled: readDevToolsDisabled() }, { headers })
        }
        if (url.pathname === '/devtools-policy' && request.method === 'POST') {
          const disabled = url.searchParams.get('disabled') !== '0'
          persistDevToolsDisabled(disabled)
          return Response.json({ disabled }, { headers })
        }
        if (url.pathname === '/update/status' && request.method === 'GET') {
          return Response.json(await updateSnapshot(), { headers })
        }
        if (url.pathname.startsWith('/update/') && request.method === 'POST') {
          if (!updatesSupported()) {
            return Response.json(
              { error: '自动更新仅在 Windows 安装版中可用' },
              { status: 400, headers },
            )
          }
          if (url.pathname === '/update/check') {
            // Return immediately; the card polls /update/status for the result.
            void checkForInstallerUpdate()
            return Response.json(await updateSnapshot(), { headers })
          }
          if (url.pathname === '/update/download') {
            void downloadInstallerUpdate()
            return Response.json(await updateSnapshot(), { headers })
          }
          if (url.pathname === '/update/apply') {
            try {
              await launchInstallerUpdate()
              return Response.json({ ok: true }, { headers })
            } catch (error) {
              return Response.json(
                { error: errorText(error) },
                { status: 409, headers },
              )
            }
          }
        }
        if (url.pathname === '/window-state' && request.method === 'GET') {
          return Response.json(currentWindowState(), { headers })
        }
        if (url.pathname === '/window-action' && request.method === 'POST') {
          const state = applyWindowAction(url.searchParams.get('action'))
          if (!state) {
            return Response.json(
              { error: 'unsupported window action' },
              { status: 400, headers },
            )
          }
          return Response.json(state, { headers })
        }
        if (url.pathname === '/download-dir' && request.method === 'GET') {
          return Response.json({ dir: downloadDir }, { headers })
        }
        if (url.pathname === '/pick-dir' && request.method === 'POST') {
          const chosen = await Utils.openFileDialog({
            startingFolder: downloadDir,
            canChooseFiles: false,
            canChooseDirectory: true,
            allowsMultipleSelection: false,
          })
          const picked = chosen?.[0]
          if (!picked) {
            return Response.json(
              { dir: downloadDir, cancelled: true },
              { headers },
            )
          }
          persistDownloadDir(picked)
          return Response.json({ dir: picked }, { headers })
        }
        if (url.pathname === '/spleeter/status' && request.method === 'GET') {
          return Response.json(spleeterStatus(), { headers })
        }
        if (
          url.pathname === '/spleeter/uninstall' &&
          request.method === 'POST'
        ) {
          try {
            return Response.json(uninstallSpleeter(), { headers })
          } catch (error) {
            return Response.json(
              { error: String(error) },
              { status: 409, headers },
            )
          }
        }
        if (url.pathname === '/spleeter/install' && request.method === 'POST') {
          try {
            const body = (await request.json()) as { proxy?: unknown }
            const proxy = typeof body.proxy === 'string' ? body.proxy : ''
            return Response.json(startSpleeterInstall(proxy), { headers })
          } catch {
            return Response.json(startSpleeterInstall(), { headers })
          }
        }
        if (
          url.pathname === '/spleeter/install-root' &&
          request.method === 'POST'
        ) {
          try {
            const body = (await request.json()) as { path?: unknown }
            const path = typeof body.path === 'string' ? body.path : ''
            return Response.json(setSpleeterInstallRoot(path), { headers })
          } catch (error) {
            return Response.json(
              { error: String(error) },
              { status: 400, headers },
            )
          }
        }
        if (
          url.pathname === '/spleeter/library-root' &&
          request.method === 'POST'
        ) {
          try {
            const body = (await request.json()) as { path?: unknown }
            const path = typeof body.path === 'string' ? body.path : ''
            return Response.json(setSpleeterLibraryRoot(path), { headers })
          } catch (error) {
            return Response.json(
              { error: String(error) },
              { status: 400, headers },
            )
          }
        }
        if (
          url.pathname === '/spleeter/pick-library-dir' &&
          request.method === 'POST'
        ) {
          const current = spleeterStatus()
          const chosen = await Utils.openFileDialog({
            startingFolder: current.libraryRoot,
            canChooseFiles: false,
            canChooseDirectory: true,
            allowsMultipleSelection: false,
          })
          const picked = chosen?.[0]
          if (!picked) {
            return Response.json(
              { cancelled: true, status: current },
              { headers },
            )
          }
          try {
            return Response.json(
              setSpleeterLibraryRoot(picked),
              { headers },
            )
          } catch (error) {
            return Response.json(
              { error: String(error) },
              { status: 400, headers },
            )
          }
        }
        if (
          url.pathname === '/spleeter/pick-dir' &&
          request.method === 'POST'
        ) {
          const current = spleeterStatus()
          const chosen = await Utils.openFileDialog({
            startingFolder: current.installRoot,
            canChooseFiles: false,
            canChooseDirectory: true,
            allowsMultipleSelection: false,
          })
          const picked = chosen?.[0]
          if (!picked) {
            return Response.json(
              { cancelled: true, status: current },
              { headers },
            )
          }
          try {
            return Response.json(
              setSpleeterInstallRoot(picked),
              { headers },
            )
          } catch (error) {
            return Response.json(
              { error: String(error) },
              { status: 400, headers },
            )
          }
        }
        if (url.pathname === '/spleeter/jobs' && request.method === 'POST') {
          try {
            const audio = new Uint8Array(await request.arrayBuffer())
            const filename = url.searchParams.get('filename') || 'audio.bin'
            const duration = Number(url.searchParams.get('duration') ?? 900)
            const songId = Number(url.searchParams.get('songId'))
            const songName = url.searchParams.get('songName') || ''
            const job = createSpleeterJob(
              audio,
              filename,
              APP_DATA_DIR,
              Number.isFinite(duration) ? duration : 900,
              {
                songId: Number.isFinite(songId) ? songId : undefined,
                songName,
                codec: url.searchParams.get('codec') || undefined,
                bitrate: url.searchParams.get('bitrate') || undefined,
              },
            )
            return Response.json(job, { headers })
          } catch (error) {
            return Response.json(
              { error: String(error) },
              { status: 400, headers },
            )
          }
        }
        if (
          url.pathname === '/spleeter/jobs/from-url' &&
          request.method === 'POST'
        ) {
          try {
            const body = (await request.json()) as {
              url?: unknown
              filename?: unknown
              duration?: unknown
              songId?: unknown
              songName?: unknown
              codec?: unknown
              bitrate?: unknown
            }
            const audioUrl = typeof body.url === 'string' ? body.url : ''
            if (!/^https?:\/\//i.test(audioUrl)) {
              throw new Error('invalid audio url')
            }
            const response = await fetch(audioUrl, {
              signal: AbortSignal.timeout(120_000),
            })
            if (!response.ok) {
              throw new Error(`audio request failed (${response.status})`)
            }
            const audio = new Uint8Array(await response.arrayBuffer())
            const filename =
              typeof body.filename === 'string' ? body.filename : 'audio.bin'
            const duration =
              typeof body.duration === 'number' ? body.duration : 900
            const job = createSpleeterJob(
              audio,
              filename,
              APP_DATA_DIR,
              Number.isFinite(duration) ? duration : 900,
              {
                songId:
                  typeof body.songId === 'number'
                    ? body.songId
                    : undefined,
                songName:
                  typeof body.songName === 'string'
                    ? body.songName
                    : '',
                codec:
                  typeof body.codec === 'string'
                    ? body.codec
                    : undefined,
                bitrate:
                  typeof body.bitrate === 'string'
                    ? body.bitrate
                    : undefined,
              },
            )
            return Response.json(job, { headers })
          } catch (error) {
            return Response.json(
              { error: String(error) },
              { status: 400, headers },
            )
          }
        }
        const spleeterStemMatch = url.pathname.match(
          /^\/spleeter\/jobs\/([^/]+)\/stems\/(vocals|accompaniment)$/,
        )
        if (spleeterStemMatch && request.method === 'GET') {
          const [, id, stem] = spleeterStemMatch
          const stemPath = getSpleeterStem(id, stem)
          if (!stemPath) {
            return Response.json(
              { error: '分离结果不存在或尚未完成' },
              { status: 404, headers },
            )
          }
          return new Response(Bun.file(stemPath), {
            headers: {
              ...headers,
              'Content-Type': spleeterAudioType(stemPath),
            },
          })
        }
        const spleeterJobMatch = url.pathname.match(
          /^\/spleeter\/jobs\/([^/]+)$/,
        )
        if (spleeterJobMatch && request.method === 'GET') {
          const job = getSpleeterJob(spleeterJobMatch[1])
          if (!job) {
            return Response.json(
              { error: 'Spleeter 任务不存在' },
              { status: 404, headers },
            )
          }
          return Response.json(
            {
              id: job.id,
              status: job.status,
              progress: job.progress,
              error: job.error,
              libraryPath: job.outputDir,
              codec: job.codec,
              bitrate: job.bitrate,
              stems:
                job.status === 'done'
                  ? {
                      vocals: `/spleeter/jobs/${job.id}/stems/vocals`,
                      accompaniment: `/spleeter/jobs/${job.id}/stems/accompaniment`,
                    }
                  : null,
            },
            { headers },
          )
        }
        if (url.pathname === '/open-dir' && request.method === 'POST') {
          mkdirSync(downloadDir, { recursive: true })
          Utils.openPath(downloadDir)
          return Response.json({ dir: downloadDir }, { headers })
        }
        if (url.pathname === '/save-file' && request.method === 'POST') {
          const name = url.searchParams.get('name') ?? 'download.opus'
          mkdirSync(downloadDir, { recursive: true })
          const target = uniqueDownloadPath(name)
          const bytes = await request.arrayBuffer()
          await Bun.write(target, bytes)
          return Response.json({ path: target }, { headers })
        }
        if (url.pathname === '/audio-cache/dir' && request.method === 'GET') {
          return Response.json(
            { dir: audioCacheDir, canPick: true },
            { headers },
          )
        }
        if (url.pathname === '/audio-cache/pick-dir' && request.method === 'POST') {
          const chosen = await Utils.openFileDialog({
            startingFolder: audioCacheDir,
            canChooseFiles: false,
            canChooseDirectory: true,
            allowsMultipleSelection: false,
          })
          const picked = chosen?.[0]
          if (!picked) {
            return Response.json(
              { dir: audioCacheDir, cancelled: true },
              { headers },
            )
          }
          persistAudioCacheDir(picked)
          return Response.json({ dir: picked, cancelled: false }, { headers })
        }
        if (url.pathname === '/audio-cache/open-dir' && request.method === 'POST') {
          mkdirSync(audioCacheDir, { recursive: true })
          Utils.openPath(audioCacheDir)
          return Response.json({ dir: audioCacheDir }, { headers })
        }
        if (url.pathname === '/audio-cache' && request.method === 'GET') {
          const items = readAudioCacheIndex()
          if (syncAudioCacheFiles(items)) writeAudioCacheIndex(items)
          const assets = readAudioAssetIndex()
          const coversById = new Map<number, string>()
          for (const [coverUrl, name] of Object.entries(assets)) {
            const match = /^(\d+)\.cover\./.exec(name)
            if (match) coversById.set(Number(match[1]), coverUrl)
          }
          const live = items
            .filter((item) => existsSync(audioCachePath(item)))
            .sort((a, b) => b.createdAt - a.createdAt)
            .map((item) => ({
              ...item,
              // Old cache entries did not store picUrl; recover it from the
              // cover sidecar mapping so "play all cached" still has artwork.
              picUrl: item.picUrl ?? coversById.get(item.id),
            }))
          return Response.json({ dir: audioCacheDir, items: live }, { headers })
        }
        if (url.pathname === '/audio-cache/meta' && request.method === 'GET') {
          const id = Number(url.searchParams.get('id'))
          if (!Number.isSafeInteger(id) || id <= 0) {
            return Response.json({ error: 'invalid id' }, { status: 400, headers })
          }
          const source = url.searchParams.get('source') || ''
          const item = readAudioCacheIndex().find(
            (entry) => entry.key === audioCacheKey(id, source),
          )
          if (!item || !existsSync(audioCachePath(item))) {
            // A normal cache miss: 404 would show up as a red console error on
            // every uncached track even though the caller handles it.
            return new Response(null, { status: 204, headers })
          }
          return Response.json(item, { headers })
        }
        if (url.pathname === '/audio-cache/file' && request.method === 'GET') {
          const id = Number(url.searchParams.get('id'))
          if (!Number.isSafeInteger(id) || id <= 0) {
            return Response.json({ error: 'invalid id' }, { status: 400, headers })
          }
          const source = url.searchParams.get('source') || ''
          const item = readAudioCacheIndex().find(
            (entry) => entry.key === audioCacheKey(id, source),
          )
          // Fall back to the legacy numeric filename only for the official copy.
          const target = item
            ? audioCachePath(item)
            : source
              ? ''
              : join(audioCacheDir, `${id}.opus`)
          if (!existsSync(target)) {
            return new Response(null, { status: 204, headers })
          }
          return new Response(Bun.file(target), {
            headers: {
              ...headers,
              'content-type': 'audio/ogg',
              'cache-control': 'no-store',
            },
          })
        }
        if (url.pathname === '/audio-cache/asset' && request.method === 'GET') {
          const kind = url.searchParams.get('kind')
          const id = Number(url.searchParams.get('id'))
          if (kind === 'cover') {
            const coverUrl = url.searchParams.get('url') || ''
            const name = readAudioAssetIndex()[coverUrl]
            if (!name) return new Response(null, { status: 204, headers })
            const target = coverAssetPath(name)
            if (!existsSync(target)) {
              return new Response(null, { status: 204, headers })
            }
            const ext = name.split('.').pop() || 'jpg'
            return new Response(Bun.file(target), {
              headers: {
                ...headers,
                'content-type': assetContentType(ext),
                'cache-control': 'no-store',
              },
            })
          }
          if (kind === 'lyrics') {
            if (!Number.isSafeInteger(id) || id <= 0) {
              return Response.json(
                { error: 'invalid id' },
                { status: 400, headers },
              )
            }
            const target = lyricsAssetPath(id)
            if (!existsSync(target)) {
              return new Response(null, { status: 204, headers })
            }
            return new Response(Bun.file(target), {
              headers: {
                ...headers,
                'content-type': 'application/json',
                'cache-control': 'no-store',
              },
            })
          }
          return Response.json(
            { error: 'invalid kind' },
            { status: 400, headers },
          )
        }
        if (url.pathname === '/audio-cache/asset' && request.method === 'POST') {
          const kind = url.searchParams.get('kind')
          const id = Number(url.searchParams.get('id'))
          if (!Number.isSafeInteger(id) || id <= 0) {
            return Response.json(
              { error: 'invalid id' },
              { status: 400, headers },
            )
          }
          const bytes = await request.arrayBuffer()
          if (!bytes.byteLength) {
            return Response.json(
              { error: 'empty asset' },
              { status: 400, headers },
            )
          }
          mkdirSync(audioCacheDir, { recursive: true })
          if (kind === 'cover') {
            const coverUrl = url.searchParams.get('url') || ''
            if (!coverUrl) {
              return Response.json(
                { error: 'invalid url' },
                { status: 400, headers },
              )
            }
            const ext = safeAssetExt(url.searchParams.get('ext'))
            const name = `${id}.cover.${ext}`
            try {
              for (const existing of readdirSync(audioCacheDir)) {
                if (
                  existing.startsWith(`${id}.cover.`) &&
                  existing !== name
                ) {
                  rmSync(join(audioCacheDir, existing), { force: true })
                }
              }
            } catch {
              // First write.
            }
            await Bun.write(coverAssetPath(name), bytes)
            const index = readAudioAssetIndex()
            const previous = index[coverUrl]
            if (previous && previous !== name) {
              rmSync(coverAssetPath(previous), { force: true })
            }
            index[coverUrl] = name
            writeAudioAssetIndex(index)
            return Response.json({ ok: true, name }, { headers })
          }
          if (kind === 'lyrics') {
            await Bun.write(lyricsAssetPath(id), bytes)
            return Response.json({ ok: true }, { headers })
          }
          return Response.json(
            { error: 'invalid kind' },
            { status: 400, headers },
          )
        }
        if (url.pathname === '/audio-cache/asset' && request.method === 'DELETE') {
          const kind = url.searchParams.get('kind')
          if (kind === 'cover') {
            const coverUrl = url.searchParams.get('url') || ''
            const index = readAudioAssetIndex()
            const name = index[coverUrl]
            if (name) {
              rmSync(coverAssetPath(name), { force: true })
              delete index[coverUrl]
              writeAudioAssetIndex(index)
            }
          } else if (kind === 'lyrics') {
            const id = Number(url.searchParams.get('id'))
            if (Number.isSafeInteger(id) && id > 0) {
              rmSync(lyricsAssetPath(id), { force: true })
            }
          }
          return Response.json({ ok: true }, { headers })
        }
        if (url.pathname === '/audio-cache' && request.method === 'POST') {
          let meta: AudioCacheMeta
          try {
            meta = JSON.parse(url.searchParams.get('meta') ?? '') as AudioCacheMeta
          } catch {
            return Response.json({ error: 'invalid meta' }, { status: 400, headers })
          }
          const id = Number(meta.id)
          if (!Number.isSafeInteger(id) || id <= 0) {
            return Response.json({ error: 'invalid id' }, { status: 400, headers })
          }
          const bytes = await request.arrayBuffer()
          if (!bytes.byteLength) {
            return Response.json({ error: 'empty audio' }, { status: 400, headers })
          }
          mkdirSync(audioCacheDir, { recursive: true })
          const source =
            typeof meta.source === 'string' ? meta.source.slice(0, 60) : ''
          const key = audioCacheKey(id, source)
          const existing = readAudioCacheIndex()
          const previous = existing.find((entry) => entry.key === key)
          const name = String(meta.name ?? '').slice(0, 300)
          const file = audioCacheFileFor(
            existing,
            id,
            name,
            previous?.file,
            key,
            source,
          )
          const target = join(audioCacheDir, file)
          await Bun.write(target, bytes)
          // Matched copies get their own file; only the official copy replaces
          // the legacy `<id>.opus` name.
          const legacy = join(audioCacheDir, `${id}.opus`)
          if (!source && legacy !== target && existsSync(legacy)) {
            rmSync(legacy, { force: true })
          }
          const item: AudioCacheMeta = {
            key,
            id,
            source: source || undefined,
            name,
            size: bytes.byteLength,
            createdAt: Number(meta.createdAt) || Date.now(),
            artists: meta.artists ? String(meta.artists).slice(0, 300) : undefined,
            duration: Number(meta.duration) || undefined,
            bitrate: Number(meta.bitrate) || undefined,
            trialEnd: Number(meta.trialEnd) || 0,
            lyricSongId: Number(meta.lyricSongId) || undefined,
            picUrl: meta.picUrl
              ? String(meta.picUrl).slice(0, 1000)
              : undefined,
            webUrl: meta.webUrl ? String(meta.webUrl).slice(0, 1000) : undefined,
            file,
          }
          const items = existing.filter((entry) => entry.key !== key)
          const next = pruneAudioCache([...items, item])
          writeAudioCacheIndex(next)
          return Response.json(item, { headers })
        }
        if (url.pathname === '/audio-cache' && request.method === 'DELETE') {
          const rawId = url.searchParams.get('id')
          if (rawId) {
            const id = Number(rawId)
            if (!Number.isSafeInteger(id) || id <= 0) {
              return Response.json({ error: 'invalid id' }, { status: 400, headers })
            }
            const items = readAudioCacheIndex()
            const source = url.searchParams.get('source') || ''
            if (source) {
              // Drop one provider's copy; the official one and the lyrics stay.
              const key = audioCacheKey(id, source)
              const item = items.find((entry) => entry.key === key)
              if (item) rmSync(audioCachePath(item), { force: true })
              writeAudioCacheIndex(items.filter((entry) => entry.key !== key))
            } else {
              for (const entry of items.filter((item) => item.id === id)) {
                rmSync(audioCachePath(entry), { force: true })
              }
              rmSync(join(audioCacheDir, `${id}.opus`), { force: true })
              rmSync(lyricsAssetPath(id), { force: true })
              writeAudioCacheIndex(items.filter((entry) => entry.id !== id))
            }
          } else {
            for (const item of readAudioCacheIndex()) {
              rmSync(audioCachePath(item), { force: true })
            }
            writeAudioCacheIndex([])
            clearAudioCacheAssets()
          }
          return Response.json({ ok: true }, { headers })
        }
        if (url.pathname === '/aux-windows' && request.method === 'GET') {
          return Response.json(auxWindowsState(), { headers })
        }
        if (url.pathname === '/lyrics-window' && request.method === 'GET') {
          return Response.json({ visible: lyricsWindowVisible() }, { headers })
        }
        if (url.pathname === '/lyrics-window' && request.method === 'POST') {
          return Response.json(
            { visible: applyLyricsAction(url.searchParams.get('action')) },
            { headers },
          )
        }
        if (url.pathname === '/mini-window' && request.method === 'GET') {
          return Response.json({ visible: miniWindowVisible() }, { headers })
        }
        if (url.pathname === '/mini-window' && request.method === 'POST') {
          return Response.json(
            { visible: applyMiniAction(url.searchParams.get('action')) },
            { headers },
          )
        }
        if (url.pathname === '/command' && request.method === 'POST') {
          const rawValue = url.searchParams.get('value')
          const value = rawValue === null ? undefined : Number(rawValue)
          return Response.json(
            { ok: applyCommand(url.searchParams.get('action'), value) },
            { headers },
          )
        }
        if (url.pathname === '/lyrics-state' && request.method === 'GET') {
          return Response.json(lyricsState, { headers })
        }
        if (url.pathname === '/lyrics-state' && request.method === 'POST') {
          const body = (await request.json().catch(() => null)) as {
            type?: string
            time?: number
            playing?: boolean
          } | null
          if (body?.type === 'time') {
            // Progress-only update; merge into the last full snapshot.
            if (lyricsState) {
              lyricsState = {
                ...lyricsState,
                time: typeof body.time === 'number' ? body.time : lyricsState.time,
                playing: Boolean(body.playing),
              }
            }
          } else if (body) {
            lyricsState = body as Record<string, unknown>
          }
          return Response.json({ ok: true }, { headers })
        }
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : 'download bridge error' },
          { status: 500, headers },
        )
      }
      return new Response('Not found', { status: 404, headers })
    },
  })
  console.log(`[desktop] download bridge ready on http://127.0.0.1:${DOWNLOAD_BRIDGE_PORT}`)
} catch (error) {
  console.error('[desktop] failed to start download bridge:', error)
}

console.log('[desktop] Electrobun app started')
