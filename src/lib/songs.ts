import { msg } from '@lingui/core/macro'
import { i18n } from '../i18n'
import type { Album, Artist, Mv, NoCopyrightRcmd, Playlist, Song, SongPrivilege } from '../types'

export type RawSong = {
  id: number
  name: string
  dt?: number
  duration?: number
  fee?: number
  st?: number
  noCopyrightRcmd?: NoCopyrightRcmd | null
  privilege?: SongPrivilege
  mv?: number
  mvid?: number
  alia?: string[]
  tns?: string[]
  ar?: Artist[]
  artists?: Artist[]
  al?: Album & { picUrl?: string }
  album?: Album & { picUrl?: string }
  song?: RawSong
}

/** NetEase uses an empty / 纯音乐 lyric for instrumental tracks. */
export function isInstrumentalSong(
  song: Pick<Song, 'lyric' | 'isNotLyric'> | null | undefined,
) {
  if (!song) return false
  return Boolean(song.isNotLyric) || Boolean(song.lyric?.includes('纯音乐，请欣赏'))
}

export function normalizeSong(raw: RawSong): Song {
  const target = raw.song ?? raw
  const ar = target.ar ?? target.artists ?? []
  const al = target.al ?? target.album ?? { id: 0, name: i18n._(msg`未知专辑`) }
  return {
    id: target.id,
    name: target.name,
    ar,
    al: {
      id: al.id,
      name: al.name,
      picUrl: al.picUrl,
    },
    dt: target.dt ?? target.duration ?? 0,
    fee: target.fee,
    st: target.st,
    noCopyrightRcmd: target.noCopyrightRcmd ?? null,
    privilege: target.privilege,
    mv: target.mv,
    mvid: target.mvid,
    alia: target.alia,
    tns: target.tns,
  }
}

export function normalizeSongs(list: RawSong[] | undefined | null): Song[] {
  if (!Array.isArray(list)) return []
  return list.map(normalizeSong)
}

export function normalizePlaylist(raw: Playlist): Playlist {
  return {
    ...raw,
    coverImgUrl: raw.coverImgUrl ?? raw.picUrl ?? '',
    // `/recommend/resource` reports `playcount` while every other endpoint
    // uses `playCount`, so the home recommendation cards showed 0 plays.
    playCount: raw.playCount ?? raw.playcount ?? 0,
    tags: raw.tags ?? [],
  }
}

export function normalizeMv(raw: Mv): Mv {
  return {
    ...raw,
    cover: raw.cover ?? raw.picUrl ?? '',
    artistName:
      raw.artistName ??
      (raw.artists?.map((artist) => artist.name).join(' / ') ?? ''),
    playCount: raw.playCount ?? 0,
  }
}

/** Used when a trial payload carries no usable window or file length. */
const DEFAULT_TRIAL_SECONDS = 30

/**
 * Length in seconds of the trial clip returned by `/song/url/v1`, or null
 * when the full track is available.
 *
 * For a trial NetEase serves a separate short file. `freeTrialInfo` only says
 * which part of the original track that clip was cut from (for example
 * `{ start: 87, end: 117 }`), so the clip itself plays from 0 to
 * `end - start`, not to `end`. `fileTimeMs` is the `time` field: the length of
 * the file actually returned, which also caps the result.
 */
export function trialLengthSeconds(
  info: { start?: number | null; end?: number | null } | null | undefined,
  fileTimeMs?: number | null,
): number | null {
  if (!info) return null
  const start = Number(info.start) || 0
  const end = Number(info.end)
  let seconds = Number.isFinite(end) && end > start ? end - start : 0
  // Some payloads report the window in milliseconds.
  if (seconds > 600) seconds /= 1000
  const fileSeconds = Number(fileTimeMs) > 0 ? Number(fileTimeMs) / 1000 : 0
  if (fileSeconds && (!seconds || fileSeconds < seconds)) seconds = fileSeconds
  return seconds > 0 ? Math.max(1, Math.round(seconds)) : DEFAULT_TRIAL_SECONDS
}

/**
 * NetEase's copyright hint for a row (e.g. "其它版本可播"), also rendered as
 * the list tag. Empty means the song carries no hint.
 */
export function copyrightHint(song: Pick<Song, 'noCopyrightRcmd'>) {
  return song.noCopyrightRcmd?.typeDesc?.trim() ?? ''
}

/**
 * NetEase reports play rights per listener: `st < 0` (usually -200) means the
 * track has no license at all, while `st >= 0 && pl === 0` usually means it
 * needs a login or VIP subscription.
 */
export function isCopyrightBlocked(
  song: Pick<Song, 'privilege'> & { st?: number },
) {
  // Playlist rows carry `st` directly; `/song/detail` puts it in `privilege`.
  const st = song.privilege?.st ?? song.st
  return typeof st === 'number' && st < 0
}

/**
 * Tag shown on list / queue rows. An explicit "no copyright" verdict wins over
 * NetEase's own hint (e.g. "其它版本可播"); songs with neither get no tag.
 */
export function availabilityTag(
  song: Pick<Song, 'privilege' | 'noCopyrightRcmd'> & { st?: number },
) {
  if (isCopyrightBlocked(song)) return i18n._(msg`无版权`)
  return copyrightHint(song)
}

/**
 * Whether the track is unavailable on NetEase but has a plausible replacement:
 * no license at all (`st < 0`), or only another edition is licensed. These are
 * the rows the "可换源" filter keeps, and the rows `/song/url/match` can fix.
 */
export function needsUnblock(
  song: Pick<Song, 'privilege' | 'noCopyrightRcmd'> & { st?: number },
) {
  // VIP rows are not "grey": a subscription plays them as-is, and counting
  // them made the filter badge show ~950 of 1349 instead of the few dozen
  // actually missing from the catalogue.
  return isCopyrightBlocked(song) || Boolean(copyrightHint(song))
}

/**
 * Whether NetEase can accept this track into an account playlist.
 *
 * Delisted songs and rows that only have "其它版本可播" are rejected by
 * `/playlist/tracks` (body code 401). A matched/alternative edition is likewise
 * not the catalogue entry the online playlist expects. Those tracks must be
 * saved to a local playlist instead.
 */
export function canCollectOnline(
  song: Pick<
    Song,
    | 'privilege'
    | 'noCopyrightRcmd'
    | 'unblocked'
    | 'alternativeSongId'
    | 'matchedSource'
  > & { st?: number },
) {
  if (needsUnblock(song)) return false
  return !(song.unblocked || song.alternativeSongId || song.matchedSource)
}
