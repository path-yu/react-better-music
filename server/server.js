require('dotenv').config()
const fs = require('fs')
const path = require('path')
const express = require('express')
const axios = require('axios')
const request = require('./util/request')
const packageJSON = require('./package.json')
const exec = require('child_process').exec
const cache = require('./util/apicache').middleware
const { cookieToJson, getCookieHeader, hasCookie } = require('./util/index')
const fileUpload = require('express-fileupload')
const compression = require('compression')
const decode = require('safe-decode-uri-component')
const logger = require('./util/logger.js')

/** Never write a session cookie passed as `?cookie=` into the console log. */
const redactUrl = (url) =>
  String(url).replace(/([?&]cookie=)[^&]*/gi, '$1[redacted]')
const { APP_CONF } = require('./util/config.json')
const { createHttpAgent, createHttpsAgent } = require('./util/ipv4Agent')
const { installRemoteControl } = require('./remoteControl')
const audioTee = require('./audioTee')
const matchedMedia = require('./util/matchedMedia')

/** NetEase's own CDN, the only host the audio proxy always trusts. */
const NETEASE_MEDIA_URL = /^https?:\/\/[^/]*music\.126\.net\//
/** Bilibili DASH audio; needs a bilibili referer to be streamed. */
const BILIBILI_MEDIA_URL = /^https?:\/\/[^/]*(bilivideo\.(com|cn)|hdslb\.com)\//

// Media proxy requests also force IPv4 with Happy Eyeballs disabled, otherwise
// the first request can wait ~10s for an unreachable IPv6 connection.
const httpProxyAgent = createHttpAgent()
const httpsProxyAgent = createHttpsAgent()

/**
 * The version check result.
 * @readonly
 * @enum {number}
 */
const VERSION_CHECK_RESULT = {
  FAILED: -1,
  NOT_LATEST: 0,
  LATEST: 1,
}

/**
 * @typedef {{
 *   identifier?: string,
 *   route: string,
 *   module: any
 * }} ModuleDefinition
 */

/**
 * @typedef {{
 *   port?: number,
 *   host?: string,
 *   checkVersion?: boolean,
 *   moduleDefs?: ModuleDefinition[]
 * }} NcmApiOptions
 */

/**
 * @typedef {{
 *   status: VERSION_CHECK_RESULT,
 *   ourVersion?: string,
 *   npmVersion?: string,
 * }} VersionCheckResult
 */

/**
 * @typedef {{
 *  server?: import('http').Server,
 * }} ExpressExtension
 */

/**
 * Get the module definitions dynamically.
 *
 * @param {string} modulesPath The path to modules (JS).
 * @param {Record<string, string>} [specificRoute] The specific route of specific modules.
 * @param {boolean} [doRequire] If true, require() the module directly.
 * Otherwise, print out the module path. Default to true.
 * @returns {Promise<ModuleDefinition[]>} The module definitions.
 *
 * @example getModuleDefinitions("./module", {"album_new.js": "/album/create"})
 */
async function getModulesDefinitions(
  modulesPath,
  specificRoute,
  doRequire = true,
) {
  const files = await fs.promises.readdir(modulesPath)
  const parseRoute = (/** @type {string} */ fileName) =>
    specificRoute && fileName in specificRoute
      ? specificRoute[fileName]
      : `/${fileName.replace(/\.js$/i, '').replace(/_/g, '/')}`

  const modules = files
    .reverse()
    .filter((file) => file.endsWith('.js'))
    .map((file) => {
      const identifier = file.split('.').shift()
      const route = parseRoute(file)
      const modulePath = path.join(modulesPath, file)
      const module = doRequire ? require(modulePath) : modulePath

      return { identifier, route, module }
    })

  return modules
}

/**
 * Compare two dotted version strings numerically. Segments compare as
 * numbers with a missing segment as 0; a prerelease suffix (`-beta.1`) is
 * dropped, which is enough for the update-available notice.
 */
function compareVersions(a, b) {
  const parse = (value) => {
    // Prerelease suffixes may span further dot segments (`-beta.1`), so strip
    // everything from the first `-` instead of per segment.
    const core = String(value).split('-')[0]
    return core.split('.').map((segment) => Number.parseInt(segment, 10) || 0)
  }
  const left = parse(a)
  const right = parse(b)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * Check if the version of this API is latest.
 *
 * @returns {Promise<VersionCheckResult>} If true, this API is up-to-date;
 * otherwise, this API should be upgraded and you would
 * need to notify users to upgrade it manually.
 */
async function checkVersion() {
  return new Promise((resolve) => {
    exec('npm info NeteaseCloudMusicApiEnhanced version', (err, stdout) => {
      if (!err) {
        let version = stdout.trim()

        /**
         * @param {VERSION_CHECK_RESULT} status
         */
        const resolveStatus = (status) =>
          resolve({
            status,
            ourVersion: packageJSON.version,
            npmVersion: version,
          })

        resolveStatus(
          compareVersions(packageJSON.version, version) < 0
            ? VERSION_CHECK_RESULT.NOT_LATEST
            : VERSION_CHECK_RESULT.LATEST,
        )
      } else {
        resolve({
          status: VERSION_CHECK_RESULT.FAILED,
        })
      }
    })
  })
}

function parseCorsAllowOrigins(corsAllowOrigin) {
  if (!corsAllowOrigin) {
    return null
  }

  const origins = corsAllowOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)

  return origins.length > 0 ? origins : null
}

function getCorsAllowOrigin(allowOrigins, requestOrigin) {
  if (!allowOrigins) {
    return requestOrigin || '*'
  }

  if (allowOrigins.includes('*')) {
    return '*'
  }

  if (requestOrigin && allowOrigins.includes(requestOrigin)) {
    return requestOrigin
  }

  return null
}

function createConsoleSpinner(message = '启动中') {
  if (!process.stdout.isTTY) {
    return {
      stop() {},
    }
  }

  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let index = 0
  process.stdout.write(`${frames[index]} ${message}...`)
  const timer = setInterval(() => {
    index = (index + 1) % frames.length
    process.stdout.write(`\r${frames[index]} ${message}...`)
  }, 80)

  return {
    stop() {
      clearInterval(timer)
      process.stdout.write(`\r✔ ${message} 完成。\n`)
    },
  }
}

/**
 * Construct the server of NCM API.
 *
 * @param {ModuleDefinition[]} [moduleDefs] Customized module definitions [advanced]
 * @returns {Promise<import("express").Express>} The server instance.
 */
async function constructServer(moduleDefs) {
  const app = express()
  const { CORS_ALLOW_ORIGIN } = process.env
  const allowOrigins = parseCorsAllowOrigins(CORS_ALLOW_ORIGIN)
  app.set('trust proxy', true)
  // JSON payloads (banners, playlists, lyrics) are highly compressible; the
  // local API is the first hop for every route in the web build.
  app.use(compression())

  /**
   * The embedded desktop API has to bind 0.0.0.0 so a phone can reach the
   * remote page. Do not expose the rest of the NetEase/local-library API to
   * the LAN at the same time: non-loopback clients may only use /remote.
   * Standalone API deployments do not set this flag and keep their old rules.
   */
  if (process.env.QIMIAO_REMOTE_ONLY === '1') {
    app.use((req, res, next) => {
      const address = req.socket.remoteAddress || ''
      const loopback =
        address === '127.0.0.1' ||
        address === '::1' ||
        address === '::ffff:127.0.0.1'
      if (loopback || req.path === '/remote' || req.path.startsWith('/remote/')) {
        next()
        return
      }
      res.status(403).json({ code: 403, msg: 'Remote control only' })
    })
  }

  /**
   * Serving static files
   */
  app.use(express.static(path.join(__dirname, 'public')))
  /**
   * CORS & Preflight request
   */
  app.use((req, res, next) => {
    if (req.path !== '/' && !req.path.includes('.')) {
      const corsAllowOrigin = getCorsAllowOrigin(
        allowOrigins,
        req.headers.origin,
      )
      const shouldSetVaryHeader = corsAllowOrigin && corsAllowOrigin !== '*'
      res.set({
        'Access-Control-Allow-Credentials': true,
        ...(corsAllowOrigin
          ? { 'Access-Control-Allow-Origin': corsAllowOrigin }
          : {}),
        ...(shouldSetVaryHeader ? { Vary: 'Origin' } : {}),
        'Access-Control-Allow-Headers':
          'X-Requested-With,Content-Type,X-NCM-Cookie',
        // GETs carrying X-NCM-Cookie are preflighted; let the browser reuse it.
        'Access-Control-Max-Age': '600',
        'Access-Control-Allow-Methods': 'PUT,PATCH,POST,GET,DELETE,OPTIONS',
        'Content-Type': 'application/json; charset=utf-8',
      })
    }
    req.method === 'OPTIONS' ? res.status(204).end() : next()
  })

  /**
   * Cookie Parser
   */
  app.use((req, _, next) => {
    req.cookies = {}
    getCookieHeader(req.headers)
      .split(';')
      .forEach((pair) => {
        let crack = pair.indexOf('=')
        if (crack < 1 || crack == pair.length - 1) return
        req.cookies[decode(pair.slice(0, crack)).trim()] = decode(
          pair.slice(crack + 1),
        ).trim()
      })
    // The web/desktop client sends its stored session in this header instead
    // of `?cookie=` (which leaks into URLs and logs). Like the query cookie
    // it replaces the browser cookie jar, which can hold a stale login. It is
    // parsed here, before the response cache, whose key includes req.cookies.
    const sessionHeader = req.headers['x-ncm-cookie']
    if (typeof sessionHeader === 'string' && sessionHeader) {
      req.cookies = cookieToJson(decode(sessionHeader))
    }
    next()
  })

  /**
   * Body Parser and File Upload
   */
  const MAX_UPLOAD_SIZE_MB = 500
  const MAX_UPLOAD_SIZE_BYTES = MAX_UPLOAD_SIZE_MB * 1024 * 1024

  app.use(express.json({ limit: `${MAX_UPLOAD_SIZE_MB}mb` }))
  app.use(
    express.urlencoded({ extended: false, limit: `${MAX_UPLOAD_SIZE_MB}mb` }),
  )

  app.use(
    fileUpload({
      limits: {
        fileSize: MAX_UPLOAD_SIZE_BYTES,
      },
      useTempFiles: true,
      tempFileDir: require('os').tmpdir(),
      abortOnLimit: true,
      parseNested: true,
    }),
  )

  // Phone remote control: serves /remote and keeps a tiny command/state relay
  // for the desktop renderer. Installed before the API cache so commands never
  // get cached.
  installRemoteControl(app)

  /**
   * Audio proxy for local IndexedDB caching. The music CDN does not send
   * CORS headers, so the browser cannot fetch audio bytes directly.
   */
  /**
   * Resolve NetEase song ids through a web search engine.
   *
   * `/cloudsearch?type=1` hides unlicensed tracks, but their song pages are
   * still indexed by Bing. One `site:music.163.com` query therefore returns
   * the exact id in ~200 ms, which is much faster than scanning a dozen
   * albums. The renderer cannot do this itself (CORS), so it goes through the
   * local API.
   */
  const webSongCache = new Map()
  const WEB_SONG_TTL = 10 * 60_000
  app.get('/web/song-ids', async (req, res) => {
    const keyword =
      typeof req.query.keyword === 'string' ? req.query.keyword.trim() : ''
    if (!keyword) {
      res.status(400).json({ code: 400, msg: 'Missing keyword' })
      return
    }
    const cached = webSongCache.get(keyword)
    if (cached && Date.now() - cached.at < WEB_SONG_TTL) {
      res.json({ code: 200, data: { ids: cached.ids } })
      return
    }
    try {
      const response = await axios.get('https://cn.bing.com/search', {
        params: { q: `site:music.163.com ${keyword}`, setlang: 'zh-CN' },
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
        // Short on purpose: the renderer falls back to album scanning, so a
        // blocked/slow search engine must not stall the whole lookup.
        timeout: 4000,
        validateStatus: (code) => code === 200,
      })
      const html = typeof response.data === 'string' ? response.data : ''
      const ids = [
        ...new Set(
          [...html.matchAll(/music\.163\.com\/(?:#\/)?song\?id=(\d+)/g)].map(
            (match) => match[1],
          ),
        ),
      ].slice(0, 5)
      // Keep the map bounded; entries only exist for searched keywords.
      if (webSongCache.size > 500) webSongCache.clear()
      webSongCache.set(keyword, { at: Date.now(), ids })
      res.json({ code: 200, data: { ids } })
    } catch (error) {
      res.status(502).json({ code: 502, msg: error.message })
    }
  })

  /**
   * Image proxy for third-party covers (bilibili / YouTube). Those hosts reject
   * hotlinks from the renderer — bilibili requires a referer — so the request
   * is made here with the right headers.
   */
  app.get('/image/proxy', async (req, res) => {
    const raw = typeof req.query.url === 'string' ? req.query.url : ''
    let parsed = null
    try {
      parsed = new URL(raw)
    } catch {
      parsed = null
    }
    const host = parsed ? parsed.hostname : ''
    const allowed =
      parsed &&
      parsed.protocol === 'https:' &&
      (/\.hdslb\.com$/.test(host) ||
        host === 'i.ytimg.com' ||
        host === 'img.youtube.com')
    if (!allowed) {
      res.status(400).json({ code: 400, msg: 'Invalid image url' })
      return
    }
    try {
      const response = await axios.get(raw, {
        responseType: 'stream',
        timeout: 10000,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          ...(host.endsWith('hdslb.com')
            ? { Referer: 'https://www.bilibili.com/' }
            : {}),
        },
      })
      res.setHeader(
        'Content-Type',
        response.headers['content-type'] || 'image/jpeg',
      )
      res.setHeader('Cache-Control', 'public, max-age=3600')
      response.data.pipe(res)
    } catch {
      res.status(502).end()
    }
  })

  /**
   * Open a matched video page in the system browser. WebView2 has no shell
   * bridge, so the renderer asks the local API; the host whitelist keeps this
   * from becoming a generic launcher.
   */
  app.get('/open-url', (req, res) => {
    const raw = typeof req.query.url === 'string' ? req.query.url : ''
    let parsed = null
    try {
      parsed = new URL(raw)
    } catch {
      parsed = null
    }
    const host = parsed ? parsed.hostname : ''
    const allowed =
      parsed &&
      parsed.protocol === 'https:' &&
      ((/(^|\.)bilibili\.com$/.test(host) &&
        parsed.pathname.startsWith('/video/')) ||
        ((host === 'www.youtube.com' ||
          host === 'm.youtube.com' ||
          host === 'youtube.com') &&
          parsed.pathname === '/watch') ||
        (host === 'youtu.be' && parsed.pathname.length > 1))
    if (!allowed) {
      res.status(400).json({ code: 400, msg: 'Invalid url' })
      return
    }
    const { spawn } = require('child_process')
    // Pass the normalised URL and never go through cmd.exe: `start` parses
    // `&`/`^`/`|` as command separators, so a URL like
    // `https://youtu.be/watch?v=a&calc.exe` would run `calc.exe`. rundll32
    // takes argv verbatim and lets the OS open the default browser.
    const target = parsed.href
    const command =
      process.platform === 'win32'
        ? 'rundll32'
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open'
    const args =
      process.platform === 'win32'
        ? ['url.dll,FileProtocolHandler', target]
        : [target]
    try {
      spawn(command, args, { detached: true, stdio: 'ignore' }).unref()
      res.json({ code: 200 })
    } catch (error) {
      res.status(500).json({ code: 500, msg: error.message })
    }
  })

  app.get('/audio/proxy', async (req, res) => {
    // Express has already decoded the query string; decoding again would throw
    // on media URLs that contain a literal percent sign.
    const raw = typeof req.query.url === 'string' ? req.query.url : ''
    // NetEase CDN plus the third-party URLs `/song/url/match` just resolved.
    // Anything else stays rejected, so this endpoint is not an open proxy.
    if (!raw || !(NETEASE_MEDIA_URL.test(raw) || matchedMedia.has(raw))) {
      res.status(400).json({ code: 400, msg: 'Invalid audio url' })
      return
    }
    const fetchUpstream = (range) =>
      axios.get(raw, {
        responseType: 'stream',
        timeout: 30000,
        proxy: false,
        httpAgent: httpProxyAgent,
        httpsAgent: httpsProxyAgent,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          // Third-party providers may reject a foreign referer.
          ...(NETEASE_MEDIA_URL.test(raw)
            ? { Referer: 'https://music.163.com/' }
            : {}),
          // Bilibili rejects its own CDN URLs without a bilibili referer.
          ...(BILIBILI_MEDIA_URL.test(raw)
            ? { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' }
            : {}),
          ...(range ? { Range: range } : {}),
        },
        validateStatus: () => true,
      })
    const sendUpstream = (response) => {
      // Only successful media responses are worth caching. A transient 403/404
      // must not be stored for five minutes with the audio cache headers.
      if (response.status !== 200 && response.status !== 206) {
        response.data.on('error', () => undefined)
        response.data.destroy()
        res.setHeader('Cache-Control', 'no-store')
        res.status(502).json({
          code: 502,
          msg: 'Audio fetch failed',
        })
        return
      }
      res.status(response.status)
      for (const name of [
        'content-type',
        'content-length',
        'accept-ranges',
        'content-range',
      ]) {
        const value = response.headers[name]
        if (value) res.setHeader(name, value)
      }
      // Signed media URLs stay valid for roughly 20 minutes; let the browser
      // reuse the bytes for a while instead of re-downloading on every replay.
      res.setHeader('Cache-Control', 'private, max-age=300')
      response.data.pipe(res)
      response.data.on('error', () => res.destroy())
    }
    try {
      // Playback, seeks and the offline-cache download of one track share a
      // single CDN download (see audioTee.js).
      const existing = audioTee.getEntry(raw)
      if (existing && audioTee.serve(existing, req, res)) return
      if (!existing && audioTee.isFullRequest(req.headers.range)) {
        const started = await audioTee.startDownload(raw, () => fetchUpstream())
        if (started.entry && audioTee.serve(started.entry, req, res)) return
        if (started.response) {
          sendUpstream(started.response)
          return
        }
      }
      sendUpstream(await fetchUpstream(req.headers.range))
    } catch (error) {
      console.error('[audio proxy]', error.message)
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.setHeader('Cache-Control', 'no-store')
      res.status(502).json({
        code: 502,
        msg: 'Audio fetch failed',
      })
    }
  })

  /**
   * Validate a NetEase video/CDN URL without exposing the renderer to CORS.
   * A removed MV can still have a signed URL whose body is a 404 HTML/video
   * response; probing it here lets the UI show a proper unavailable state
   * instead of letting <video> emit MEDIA_ELEMENT_ERROR: Format error.
   */
  app.get('/media/probe', async (req, res) => {
    const raw = typeof req.query.url === 'string' ? req.query.url : ''
    let parsed
    try {
      parsed = new URL(raw)
    } catch {
      res.status(400).json({ ok: false, msg: 'Invalid media url' })
      return
    }
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !/(^|\.)126\.net$/i.test(parsed.hostname)
    ) {
      res.status(400).json({ ok: false, msg: 'Invalid media host' })
      return
    }
    try {
      const response = await axios.get(raw, {
        responseType: 'stream',
        timeout: 15000,
        proxy: false,
        httpAgent: httpProxyAgent,
        httpsAgent: httpsProxyAgent,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Referer: 'https://music.163.com/',
          Range: 'bytes=0-0',
        },
        validateStatus: () => true,
      })
      const contentType = String(response.headers['content-type'] ?? '')
      response.data.on('error', () => undefined)
      response.data.destroy()
      const ok =
        response.status >= 200 &&
        response.status < 300 &&
        !contentType.startsWith('text/html')
      res.setHeader('Cache-Control', 'no-store')
      res.json({
        ok,
        status: response.status,
        contentType,
      })
    } catch (error) {
      res.setHeader('Cache-Control', 'no-store')
      res.status(502).json({ ok: false, status: 502, msg: error.message })
    }
  })

  /**
   * Guest/local library (desktop app, no NetEase login required).
   *
   * These routes intentionally sit before the API cache middleware: mutations
   * and reads must always hit the JSON file, otherwise a newly created playlist
   * would appear stale for two minutes.
   */
  const localLibrary = require('./util/localLibrary')
  const ytdlp = require('./util/ytdlp')
  const localRoute = (handler) => async (req, res) => {
    try {
      res.json({ code: 200, data: await handler(req) })
    } catch (error) {
      const status = Number(error?.status) || 500
      res.status(status).json({
        code: status,
        msg: error?.message || 'Local library error',
      })
    }
  }

  app.get(
    '/local/library',
    localRoute(() => localLibrary.getState()),
  )
  // YouTube source support: status of the yt-dlp binary, and a one-click
  // install of the official release into the app-data bin directory.
  app.get(
    '/youtube/ytdlp',
    localRoute(() => ytdlp.status()),
  )
  app.post(
    '/youtube/ytdlp',
    localRoute(() => ytdlp.install()),
  )
  app.post(
    '/local/playlists',
    localRoute((req) =>
      localLibrary.createPlaylist(
        req.body?.name,
        req.body?.songs,
        req.body?.coverUrl,
      ),
    ),
  )
  app.patch(
    '/local/playlists/:id',
    localRoute((req) => localLibrary.updatePlaylist(req.params.id, req.body)),
  )
  app.put(
    '/local/playlists/:id',
    localRoute((req) => localLibrary.updatePlaylist(req.params.id, req.body)),
  )
  app.delete(
    '/local/playlists/:id',
    localRoute((req) => localLibrary.deletePlaylist(req.params.id)),
  )
  app.post(
    '/local/playlists/:id/songs',
    localRoute((req) =>
      localLibrary.addSongToPlaylist(req.params.id, req.body?.song),
    ),
  )
  app.delete(
    '/local/playlists/:id/songs/:songId',
    localRoute((req) =>
      localLibrary.removeSongFromPlaylist(req.params.id, req.params.songId),
    ),
  )
  app.post(
    '/local/subscribed-playlists',
    localRoute((req) => localLibrary.addSubscribedPlaylist(req.body?.playlist)),
  )
  app.delete(
    '/local/subscribed-playlists/:playlistId',
    localRoute((req) =>
      localLibrary.removeSubscribedPlaylist(req.params.playlistId),
    ),
  )
  app.post(
    '/local/subscribed-albums',
    localRoute((req) => localLibrary.addSubscribedAlbum(req.body?.album)),
  )
  app.delete(
    '/local/subscribed-albums/:albumId',
    localRoute((req) =>
      localLibrary.removeSubscribedAlbum(req.params.albumId),
    ),
  )
  app.post(
    '/local/subscribed-artists',
    localRoute((req) => localLibrary.addSubscribedArtist(req.body?.artist)),
  )
  app.delete(
    '/local/subscribed-artists/:artistId',
    localRoute((req) =>
      localLibrary.removeSubscribedArtist(req.params.artistId),
    ),
  )
  app.post(
    '/local/subscribed-users',
    localRoute((req) => localLibrary.addSubscribedUser(req.body?.user)),
  )
  app.delete(
    '/local/subscribed-users/:userId',
    localRoute((req) => localLibrary.removeSubscribedUser(req.params.userId)),
  )
  app.post(
    '/local/favorites',
    localRoute((req) => localLibrary.addFavorite(req.body?.song)),
  )
  app.delete(
    '/local/favorites/:songId',
    localRoute((req) => localLibrary.removeFavorite(req.params.songId)),
  )
  app.post(
    '/local/recent',
    localRoute((req) => localLibrary.recordRecent(req.body?.song)),
  )
  app.delete(
    '/local/recent',
    localRoute(() => localLibrary.clearRecent()),
  )
  app.delete(
    '/local/recent/:songId',
    localRoute((req) => localLibrary.removeRecent(req.params.songId)),
  )

  /**
   * Cache
   *
   * Large list/image payloads are deliberately not stored in the in-memory
   * API cache: a few thousand-track playlists or base64 image responses can
   * retain tens of megabytes for two minutes. The renderer already has its own
   * bounded read cache for the lightweight calls.
   */
  const cacheSkipPaths = [
    '/img/proxy',
    '/playlist/track/all',
    '/user/playlist',
    '/likelist',
    // Same URL, but the payload depends on the user's saved style preference.
    // Caching it made the tag change while the song list stayed on the old set.
    '/recommend/category/songs',
  ]
  app.use(
    cache(
      '2 minutes',
      (req, res) =>
        res.statusCode === 200 &&
        !cacheSkipPaths.some((path) => req.path.startsWith(path)),
    ),
  )

  /**
   * Special Routers
   */
  const special = {
    'daily_signin.js': '/daily_signin',
    'fm_trash.js': '/fm_trash',
    'personal_fm.js': '/personal_fm',
    'recommend_category_set.js': '/recommend/category/config',
  }

  /**
   * Load every modules in this directory
   */
  const moduleDefinitions =
    moduleDefs ||
    (await getModulesDefinitions(path.join(__dirname, 'module'), special))

  for (const moduleDef of moduleDefinitions) {
    // Register the route.
    app.all(moduleDef.route, async (req, res) => {
      ;[req.query, req.body].forEach((item) => {
        // item may be undefined (some environments / middlewares).
        // Guard access to avoid "Cannot read properties of undefined (reading 'cookie')".
        if (item && typeof item.cookie === 'string') {
          item.cookie = cookieToJson(decode(item.cookie))
        }
      })

      const queryCookie = req.query && req.query.cookie
      const bodyCookie = req.body && req.body.cookie
      const fileCookie = req.files && req.files.cookie
      const cookie = hasCookie(fileCookie)
        ? fileCookie
        : hasCookie(bodyCookie)
          ? bodyCookie
          : hasCookie(queryCookie)
            ? queryCookie
            : req.cookies
      const query = Object.assign({}, req.query, req.body, req.files, {
        cookie,
      })

      try {
        let usedCrypto = ''
        const moduleResponse = await moduleDef.module(query, (...params) => {
          const obj = [...params]
          const options = obj[2] || {}
          usedCrypto = options.crypto || ''
          let ip = ''

          if (options.randomCNIP) {
            ip = global.cnIp
          } else {
            ip = req.ip

            if (ip.substring(0, 7) == '::ffff:') {
              ip = ip.substring(7)
            }
            if (ip == '::1') {
              ip = global.cnIp
            }
          }

          obj[2] = {
            ...options,
            ip,
          }

          return request(...obj)
        })
        const displayCrypto = usedCrypto || (APP_CONF.encrypt ? 'eapi' : 'api')
        logger.info(
          `Request Success: [${displayCrypto}] ${redactUrl(decode(req.originalUrl))}`,
        )

        // 夹带私货部分：如果开启了通用解锁，并且是获取歌曲URL的接口，则尝试解锁（如果需要的话）ヾ(≧▽≦*)o
        // Routes registered directly on the app have an empty `req.baseUrl`
        // (it only exists on mounted routers), so match on `req.path`.
        if (
          req.path === '/song/url/v1' &&
          process.env.ENABLE_GENERAL_UNBLOCK === 'true'
        ) {
          const song = moduleResponse.body.data[0]
          if (
            song.freeTrialInfo !== null ||
            !song.url ||
            [1, 4].includes(song.fee)
          ) {
            const {
              matchID,
            } = require('@neteasecloudmusicapienhanced/unblockmusic-utils')
            logger.info('Starting unblock(uses general unblock):', req.query.id)
            const result = await matchID(req.query.id)
            song.url = result.data.url
            song.freeTrialInfo = null
            // Same allow-list as `/song/url/match`, so this path can be cached.
            if (song.url) matchedMedia.remember(song.url)
            logger.info('Unblock success! url:', song.url)
          }
          if (song.url && song.url.includes('kuwo')) {
            const proxy = process.env.PROXY_URL
            const useProxy = process.env.ENABLE_PROXY || 'false'
            if (useProxy === 'true' && proxy) {
              song.proxyUrl = proxy + song.url
            }
          }
        }

        const cookies = moduleResponse.cookie
        if (!query.noCookie) {
          if (Array.isArray(cookies) && cookies.length > 0) {
            if (req.protocol === 'https') {
              // Try to fix CORS SameSite Problem
              res.append(
                'Set-Cookie',
                cookies.map((cookie) => {
                  return cookie + '; SameSite=None; Secure'
                }),
              )
            } else {
              res.append('Set-Cookie', cookies)
            }
          }
        }
        if (moduleResponse.redirectUrl) {
          res.redirect(moduleResponse.status || 302, moduleResponse.redirectUrl)
          return
        }

        res.status(moduleResponse.status).send(moduleResponse.body)
      } catch (/** @type {*} */ moduleResponse) {
        logger.error(`${redactUrl(decode(req.originalUrl))}`, {
          status: moduleResponse.status,
          body: moduleResponse.body,
        })
        if (!moduleResponse.body) {
          res.status(404).send({
            code: 404,
            data: null,
            msg: 'Not Found',
          })
          return
        }
        if (moduleResponse.body.code == '301')
          moduleResponse.body.msg = '需要登录'
        if (!query.noCookie) {
          res.append('Set-Cookie', moduleResponse.cookie)
        }

        res.status(moduleResponse.status).send(moduleResponse.body)
      }
    })
  }

  return app
}

/**
 * Serve the NCM API.
 * @param {NcmApiOptions} options
 * @returns {Promise<import('express').Express & ExpressExtension>}
 */
async function serveNcmApi(options) {
  const port = Number(options.port || process.env.PORT || '3000')
  const host = options.host || process.env.HOST || ''

  const spinner = createConsoleSpinner('服务启动中')

  const checkVersionSubmission =
    options.checkVersion &&
    checkVersion().then(({ npmVersion, ourVersion, status }) => {
      if (status == VERSION_CHECK_RESULT.NOT_LATEST) {
        logger.warn(
          `最新版本: ${npmVersion}, 当前版本: ${ourVersion}, 请及时更新`,
        )
      }
    })
  const constructServerSubmission = constructServer(options.moduleDefs)

  const [_, app] = await Promise.all([
    checkVersionSubmission,
    constructServerSubmission,
  ])

  spinner.stop()

  /** @type {import('express').Express & ExpressExtension} */
  const appExt = app
  appExt.server = app.listen(port, host, () => {
    console.log(`
  ╔═╗╔═╗╦    ╔═╗╔╗╔╦ ╦╔═╗╔╗╔╔═╗╔═╗╔╦╗
  ╠═╣╠═╝║    ║╣ ║║║╠═╣╠═╣║║║║  ║╣  ║║
  ╩ ╩╩  ╩    ╚═╝╝╚╝╩ ╩╩ ╩╝╚╝╚═╝╚═╝═╩╝
    `)
    logger.info(
      `Server started successfully @ http://${host ? host : 'localhost'}:${port}`,
    )
  })

  return appExt
}

module.exports = {
  serveNcmApi,
  getModulesDefinitions,
}
