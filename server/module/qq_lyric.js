// QQ 音乐逐字歌词（QRC）适配器。
//
// QQ 的普通歌词接口只返回行级 LRC；QRC 接口 (lrctype=4) 才包含
// `[行开始,行时长]字(开始,时长)...` 形式的字级时间。这里把 QRC 解密后
// 转成项目 `src/lib/lyric.ts` 的 parseYrc 能直接消费的 YRC 文本。
const axios = require('axios')
const { decryptQrc } = require('../util/qrcDecoder.js')

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const SEARCH_URL = 'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp'
const LYRIC_URL = 'https://c.y.qq.com/qqmusic/fcgi-bin/lyric_download.fcg'
const REFERERS = ['https://c.y.qq.com/', 'https://y.qq.com/']

const normalize = (value) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[\s\-_/\\()[\]【】<>《》·.,，。!?！？'"]/g, '')

const artistParts = (value) =>
  String(value ?? '')
    .split(/[/;、,&\s]+/)
    .map(normalize)
    .filter(Boolean)

function paidFlag(pay) {
  if (pay && typeof pay === 'object') {
    return ['payplay', 'paydownload', 'payinfo', 'payalbum'].some(
      (key) => Number(pay[key]) > 0,
    )
      ? 1
      : 0
  }
  return Number(pay) > 0 ? 1 : 0
}

function score(song, name, artist, durationMs) {
  const title = normalize(song.songname)
  const target = normalize(name)
  if (!title || !target) return -1
  let value = 0
  if (title === target) value += 100
  else if (title.includes(target) || target.includes(title)) value += 55
  else return -1

  const singers = artistParts(
    (song.singer || []).map((item) => item.name).join('/'),
  )
  const targetArtists = artistParts(artist)
  if (targetArtists.some((item) => singers.includes(item))) value += 55
  else if (
    targetArtists.some((item) =>
      singers.some((singer) => singer.includes(item) || item.includes(singer)),
    )
  ) {
    value += 25
  }

  const lengthMs = Number(song.interval) * 1000
  if (durationMs > 0 && Number.isFinite(lengthMs) && lengthMs > 0) {
    const delta = Math.abs(lengthMs - durationMs)
    if (delta <= 2500) value += 35
    else if (delta <= 8000) value += 15
    else if (delta > 15_000) value -= 45
    else value -= 8
  }
  if (paidFlag(song.pay)) value += 5
  return value
}

async function searchSongs(keyword) {
  let lastError = null
  for (const referer of REFERERS) {
    try {
      const response = await axios.get(SEARCH_URL, {
        params: {
          w: keyword,
          format: 'json',
          outCharset: 'utf-8',
          ct: 24,
          qqmusic_ver: 1298,
          remoteplace: 'txt.yqq.song',
          t: 0,
          aggr: 1,
          cr: 1,
          lossless: 0,
          flag_qc: 0,
          platform: 'yqq.json',
          catZhida: 1,
          n: 30,
          p: 1,
        },
        headers: { 'User-Agent': UA, Referer: referer },
        timeout: 8000,
      })
      const list = response.data?.data?.song?.list
      if (Array.isArray(list) && list.length) return list
    } catch (error) {
      lastError = lastError ?? error
    }
  }
  if (lastError) throw lastError
  return []
}

function cdata(xml, tag) {
  const match = xml.match(
    new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`),
  )
  return match?.[1]?.trim() ?? ''
}

function decodeXmlEntities(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#10;/g, '\n')
    .replace(/&#13;/g, '\r')
}

/** Pull the QRC body out of the XML-ish decrypted payload. */
function extractQrc(decrypted) {
  const marker = 'LyricContent="'
  const start = decrypted.indexOf(marker)
  if (start < 0) return decrypted
  const body = decrypted.slice(start + marker.length)
  const end = body.lastIndexOf('"')
  return decodeXmlEntities(end >= 0 ? body.slice(0, end) : body)
}

const sanitizeWord = (value) =>
  value.replace(/\(/g, '（').replace(/\)/g, '）').replace(/[\r\n]/g, ' ')

/**
 * QRC:   [0,1080]一(0,108)路(108,108)...
 * YRC:   [0,1080](0,108,0)一(108,108,0)路...
 */
function qrcToYrc(qrc) {
  const yrc = []
  for (const rawLine of qrc.split(/\r?\n/)) {
    const line = rawLine.trim()
    const header = line.match(/^\[(\d+),(\d+)\](.*)$/)
    if (!header) continue
    const lineStart = Number(header[1])
    const lineDuration = Number(header[2])
    const body = header[3]
    const words = []
    const wordPattern = /([^()\r\n]+)\((\d+),(\d+)\)/g
    let match
    while ((match = wordPattern.exec(body))) {
      const text = match[1]
      if (!text) continue
      words.push(
        `(${match[2]},${match[3]},0)${sanitizeWord(text)}`,
      )
    }
    if (!words.length) {
      const text = body.replace(/\((\d+),(\d+)\)/g, '').trim()
      if (text) {
        words.push(
          `(${lineStart},${Math.max(1, lineDuration)},0)${sanitizeWord(text)}`,
        )
      }
    }
    if (words.length) yrc.push(`[${lineStart},${lineDuration}]${words.join('')}`)
  }
  return yrc.join('\n')
}

function parseTranslation(raw) {
  if (!raw) return ''
  const text = decodeXmlEntities(raw).trim()
  if (!text) return ''
  // Docs say contentts is plain LRC, but tolerate a hex payload if a future
  // response encrypts it too.
  if (/^[0-9a-f]+$/i.test(text) && text.length % 2 === 0) {
    try {
      return decryptQrc(text).trim()
    } catch {
      return ''
    }
  }
  return text
}

async function fetchQrc(songid, referer) {
  const response = await axios.post(
    LYRIC_URL,
    new URLSearchParams({
      version: '15',
      miniversion: '100',
      lrctype: '4',
      musicid: String(songid),
    }).toString(),
    {
      headers: {
        'User-Agent': UA,
        Referer: referer,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      timeout: 10_000,
    },
  )
  const xml = response.data
  const encrypted = cdata(xml, 'content')
  if (!encrypted) return { yrc: '', tlyric: '' }
  const decrypted = decryptQrc(encrypted)
  return {
    yrc: qrcToYrc(extractQrc(decrypted)),
    tlyric: parseTranslation(cdata(xml, 'contentts')),
  }
}

module.exports = async (query) => {
  const name = typeof query.name === 'string' ? query.name.trim() : ''
  const artist = typeof query.artist === 'string' ? query.artist.trim() : ''
  const duration = Number(query.duration) || 0
  if (!name) {
    return { status: 400, body: { code: 400, msg: '缺少歌曲名', data: null } }
  }

  try {
    // QQ's search can omit the original when too many artist names are in the
    // query (e.g. "你走以后 王恩信Est 二胖u（王訫）" returned only covers).
    // Search title-only and title+first-artist as well, then merge candidates.
    const artists = String(artist ?? '')
      .split(/[/;、,&]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    const firstArtist = artists[0]?.split(/\s+/)[0] ?? ''
    const queries = [
      `${name} ${artist}`.trim(),
      `${name} ${firstArtist}`.trim(),
      `${firstArtist} ${name}`.trim(),
      name,
    ]
    const merged = new Map()
    const uniqueQueries = [...new Set(queries)].filter(Boolean)
    const batches = await Promise.all(
      uniqueQueries.map((keyword) =>
        searchSongs(keyword).catch(() => []),
      ),
    )
    for (const batch of batches) {
      for (const song of batch) merged.set(song.songid, song)
    }
    const songs = [...merged.values()]
    let best = null
    let bestScore = -Infinity
    for (const song of songs) {
      const value = score(song, name, artist, duration)
      if (value > bestScore) {
        best = song
        bestScore = value
      }
    }
    if (!best || bestScore < 0) {
      return {
        status: 404,
        body: { code: 404, msg: 'QQ 音乐未找到匹配歌曲', data: null },
      }
    }

    let result = { yrc: '', tlyric: '' }
    let lastError = null
    for (const referer of REFERERS) {
      try {
        result = await fetchQrc(best.songid, referer)
        if (result.yrc) break
      } catch (error) {
        lastError = lastError ?? error
      }
    }
    if (!result.yrc) {
      return {
        status: 404,
        body: {
          code: 404,
          msg: lastError?.message ?? 'QQ 音乐暂无逐字歌词',
          data: {
            matched: {
              songid: best.songid,
              songmid: best.songmid,
              name: best.songname,
              singers: (best.singer || []).map((item) => item.name).join('/'),
              duration: Number(best.interval) * 1000,
            },
          },
        },
      }
    }

    return {
      status: 200,
      body: {
        code: 200,
        data: {
          matched: {
            songid: best.songid,
            songmid: best.songmid,
            name: best.songname,
            singers: (best.singer || []).map((item) => item.name).join('/'),
            duration: Number(best.interval) * 1000,
          },
          yrc: result.yrc,
          tlyric: result.tlyric,
        },
      },
    }
  } catch (error) {
    return {
      status: 502,
      body: {
        code: 502,
        msg: error?.message || 'QQ 音乐歌词服务不可用',
        data: null,
      },
    }
  }
}
