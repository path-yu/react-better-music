/**
 * Desktop dev with renderer HMR.
 *
 * `hutch electrobun dev` alone only watches the Bun main process: the window
 * loads the prebuilt `views://` bundle, so renderer edits never hot-reload.
 * This script starts Vite (mode `electrobun`, so VITE_DESKTOP / API base are
 * present) and points the Electrobun window at it through QIMIAO_DEV_URL.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'

const DEV_URL = 'http://localhost:5173'
const DEV_PORT = 5173
const isWindows = process.platform === 'win32'
const pnpm = isWindows ? 'pnpm.cmd' : 'pnpm'

let vite = null
let app = null
let stopping = false

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} exited with ${code}`))
    })
  })
}

/** Newest mtime (ms) across files/directories; directories walk recursively. */
function newestMtime(targets) {
  let newest = 0
  const visit = (target) => {
    if (!existsSync(target)) return
    const stat = statSync(target)
    if (!stat.isDirectory()) {
      if (stat.mtimeMs > newest) newest = stat.mtimeMs
      return
    }
    for (const entry of readdirSync(target)) visit(path.join(target, entry))
  }
  for (const target of targets) visit(target)
  return newest
}

/**
 * Bundle the API child process only when its sources changed. The esbuild
 * pass costs ~1s; release builds still run it unconditionally through
 * `pnpm build:electrobun`.
 */
async function prepareApiBundle() {
  const output = path.join('server', 'desktop-api.bundle.cjs')
  const sources = [
    ...readdirSync(path.join('server'))
      .filter(
        (file) =>
          /\.(c?js|mjs)$/.test(file) && file !== path.basename(output),
      )
      .map((file) => path.join('server', file)),
    path.join('server', 'module'),
    path.join('server', 'util'),
    path.join('server', 'plugins'),
    path.join('scripts', 'prepare-electrobun-api.mjs'),
  ]
  const forced = process.env.QIMIAO_REBUILD_API === '1'
  if (
    !forced &&
    existsSync(output) &&
    statSync(output).mtimeMs >= newestMtime(sources)
  ) {
    console.log('[desktop-dev] bundled API is up to date')
    return
  }
  await run(process.execPath, [path.join('scripts', 'prepare-electrobun-api.mjs')])
}

/**
 * The window loads Vite in dev, so the built renderer bundle is only a
 * fallback used when Vite stops while the app stays open. Rebuilding it on
 * every start cost ~9s; reuse it until it is missing or
 * QIMIAO_DEV_REBUILD_VIEWS=1 asks for a fresh fallback.
 */
async function prepareDevViews() {
  const output = path.join('dist-electrobun', 'index.html')
  const forced = process.env.QIMIAO_DEV_REBUILD_VIEWS === '1'
  if (!forced && existsSync(output)) {
    console.log(
      '[desktop-dev] reusing bundled views fallback (QIMIAO_DEV_REBUILD_VIEWS=1 to rebuild)',
    )
    return
  }
  await run(pnpm, ['exec', 'vite', 'build', '--mode', 'electrobun'], {
    shell: isWindows,
  })
}

async function waitForServer(url, timeout = 30_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.status < 500) return
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error(`Vite dev server did not start at ${url}`)
}

/** `kill()` leaves the Electrobun child process alive on Windows. */
function killTree(child) {
  if (!child) return
  try {
    if (isWindows) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    // already gone
  }
}

function listeningPids(port) {
  if (isWindows) {
    try {
      // Do not restrict to `-p tcp`: Vite may listen on the IPv6 loopback
      // (`[::1]:5173`), which would be missed by the IPv4-only table.
      const output = execFileSync('netstat', ['-ano'], {
        encoding: 'utf8',
      })
      const pids = new Set()
      for (const line of output.split(/\r?\n/)) {
        if (!/LISTENING/i.test(line)) continue
        const fields = line.trim().split(/\s+/)
        if (!fields[1]?.endsWith(`:${port}`)) continue
        const pid = Number(fields.at(-1))
        if (Number.isInteger(pid) && pid > 0) pids.add(pid)
      }
      return [...pids]
    } catch {
      return []
    }
  }
  try {
    const output = execFileSync(
      'lsof',
      ['-tiTCP:' + port, '-sTCP:LISTEN'],
      { encoding: 'utf8' },
    )
    return [...new Set(output.split(/\s+/).map(Number).filter(Boolean))]
  } catch {
    return []
  }
}

function killPid(pid) {
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
    })
  } else {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // Already gone.
    }
  }
}

/**
 * A previous `desktop:dev` keeps Vite on :5173. Kill that listener first; its
 * parent desktop-dev process notices Vite exiting and shuts down the old
 * Electrobun window. Then wait for the port before StrictPort starts Vite.
 */
async function stopStaleDevServer() {
  const pids = listeningPids(DEV_PORT)
  if (!pids.length) return
  console.log(
    `[desktop-dev] stopping previous dev server on :${DEV_PORT} (pid ${pids.join(', ')})…`,
  )
  for (const pid of pids) killPid(pid)

  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (!listeningPids(DEV_PORT).length) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Port ${DEV_PORT} is still in use after stopping old dev server`)
}

/**
 * Electrobun patches the app icon into `launcher.exe` and `bun.exe` on every
 * dev start. If a previous run died mid-patch (or left the Win32 `.old`
 * replacement behind), the next start aborts with `EndResourceUpdateFailed`
 * and no window opens. Removing the patched executables makes hutch copy
 * pristine templates again — cheaper than wiping the whole dev bundle, and it
 * covers both binaries (resetting only the launcher just moves the failure to
 * bun.exe).
 */
function resetDevBinaries() {
  const devRoot = path.join(process.cwd(), 'build', 'dev-win-x64')
  if (!existsSync(devRoot)) return
  let reset = 0
  for (const appDir of readdirSync(devRoot)) {
    const binDir = path.join(devRoot, appDir, 'bin')
    if (!existsSync(binDir)) continue
    for (const file of readdirSync(binDir)) {
      if (!/\.exe(\.old)?$/i.test(file)) continue
      rmSync(path.join(binDir, file), { force: true })
      reset += 1
    }
  }
  if (reset) console.log(`[desktop-dev] reset ${reset} patched binar(ies)`)
}

function shutdown(code = 0) {
  if (stopping) return
  stopping = true
  killTree(app)
  killTree(vite)
  // Give taskkill a moment before the shell tears down.
  setTimeout(() => process.exit(code), 300)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

try {
  await stopStaleDevServer()
  resetDevBinaries()

  // Start Vite first: it is what the dev window actually loads (QIMIAO_DEV_URL),
  // so its startup and dependency pre-bundling overlap with preparing the
  // desktop bundle instead of running after it.
  console.log('[desktop-dev] starting Vite (HMR)…')
  vite = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      'dev',
      '--mode',
      'electrobun',
      '--port',
      '5173',
      '--strictPort',
    ],
    { stdio: 'inherit', env: process.env },
  )
  vite.on('exit', (code) => {
    if (stopping) return
    console.error(`[desktop-dev] Vite exited (${code ?? 0})`)
    shutdown(code ?? 1)
  })

  // Dev does not typecheck or run `i18n:extract` on start (both cost ~10s and
  // keep `pnpm typecheck` / `pnpm i18n:extract` for explicit runs): extraction
  // also rewrites every `#:` source-line reference in both `.po` catalogs, so
  // it dirtied `src/locales/*.po` even when no message had changed.
  console.log('[desktop-dev] preparing desktop bundles…')
  await Promise.all([
    run('hutch', ['electrobun', 'sync'], { shell: isWindows }),
    prepareApiBundle(),
    prepareDevViews(),
  ])

  await waitForServer(DEV_URL)

  console.log('[desktop-dev] starting Electrobun…')
  app = spawn('hutch', ['electrobun', 'dev', '--watch'], {
    stdio: 'inherit',
    shell: isWindows,
    // The window loads this URL instead of views://; see src/bun/index.ts.
    env: { ...process.env, QIMIAO_DEV_URL: DEV_URL },
  })
  app.on('exit', (code) => {
    if (stopping) return
    shutdown(code ?? 0)
  })
} catch (error) {
  console.error('[desktop-dev]', error instanceof Error ? error.message : error)
  shutdown(1)
}
