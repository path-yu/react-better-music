/**
 * Browser dev in one command: Vite + the local NCM API.
 *
 * `pnpm dev` alone only serves the renderer: vite.config.ts proxies `/api` to
 * http://127.0.0.1:3000, and nothing starts that server. Running `pnpm dev`
 * and `pnpm dev:api` in two terminals works until one is closed and the other
 * lingers. This starts both, waits until the page is actually reachable, and
 * tears the pair down together. Windows needs `taskkill /T` for that: killing
 * the parent node process leaves its children running.
 */
import { spawn, spawnSync } from 'node:child_process'

const isWindows = process.platform === 'win32'
const API_PORT = 3000
const WEB_PORT = 5173
const WEB_URL = `http://localhost:${WEB_PORT}`

let api = null
let web = null
let stopping = false

/** `kill()` leaves the child process tree alive on Windows. */
function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (isWindows) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
      })
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    // Already gone.
  }
}

async function waitForWeb(url, timeout = 30_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.status < 500) return true
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return false
}

/** Any HTTP answer means the port is taken, even a 404 from the API root. */
async function apiAnswers() {
  try {
    await fetch(`http://127.0.0.1:${API_PORT}/`, {
      signal: AbortSignal.timeout(1_000),
    })
    return true
  } catch {
    return false
  }
}

function shutdown(code = 0) {
  if (stopping) return
  stopping = true
  killTree(web)
  killTree(api)
  // Give taskkill a moment before the shell tears down.
  setTimeout(() => process.exit(code), 300)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

// A `pnpm dev:api` left running in another terminal is the normal case: reuse
// it instead of spawning a second server that can only fail to bind. It keeps
// whatever code it booted with — `server/module/*.js` is scanned once at
// startup — so a long-running instance goes stale after edits.
if (await apiAnswers()) {
  console.log(
    `[dev-web] reusing the API already listening on :${API_PORT} (restart dev:api after changing server/)`,
  )
} else {
  console.log(`[dev-web] starting local API on :${API_PORT}…`)
  api = spawn(process.execPath, ['server/app.js', '--host', '127.0.0.1'], {
    stdio: 'inherit',
  })
  api.on('exit', async (code) => {
    if (stopping) return
    // Keep Vite alive either way: the API may have handed the port over to a
    // server that started at the same moment, and its own error is above.
    if (await apiAnswers()) {
      console.log(`[dev-web] another API took :${API_PORT}; continuing`)
      return
    }
    console.warn(
      `[dev-web] API exited (${code ?? 0}); /api requests will fail until :${API_PORT} answers`,
    )
  })
}

console.log(`[dev-web] starting Vite on :${WEB_PORT}…`)
web = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', 'dev', '--port', String(WEB_PORT)],
  { stdio: 'inherit' },
)
web.on('exit', (code) => {
  if (stopping) return
  shutdown(code ?? 1)
})

if (await waitForWeb(WEB_URL)) {
  console.log(`[dev-web] ready → ${WEB_URL}`)
} else {
  console.warn(`[dev-web] ${WEB_URL} is not answering yet; check the Vite output above`)
}
