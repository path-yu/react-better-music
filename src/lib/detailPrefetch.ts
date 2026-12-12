import { fetchAlbumDetail, fetchPlaylistDetail, fetchPlaylistTracks } from '../api'
import { preloadCover } from './coverPreload'
import type { AlbumDetail, Playlist, Song } from '../types'

/**
 * Card → detail prefetch.
 *
 * Hovering (or focusing) a card starts the request; the click only awaits the
 * same in-flight promise, so by the time the user commits the payload is
 * usually already here. The detail page then consumes it exactly once and
 * paints complete on its first frame — which also gives the shared-element
 * transition a real cover to morph into.
 *
 * Requests are deduped per id (a second hover never re-fetches) and the
 * resolved cache is capped so sweeping the mouse across a grid cannot grow it
 * without bound.
 */
export interface PlaylistPrefetch {
  detail: Playlist
  songs: Song[]
}

const PLAYLIST_LIMIT = 300
const CACHE_LIMIT = 12

const playlistData = new Map<string, PlaylistPrefetch>()
const playlistInflight = new Map<string, Promise<PlaylistPrefetch | null>>()
const albumData = new Map<string, AlbumDetail>()
const albumInflight = new Map<string, Promise<AlbumDetail | null>>()

function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.set(key, value)
  while (cache.size > limit) {
    const oldest = cache.keys().next().value
    if (oldest === undefined || oldest === key) break
    cache.delete(oldest)
  }
}

/** Start (or join) the playlist request. Safe to call on every hover. */
export function ensurePlaylistPrefetch(
  id: string | number,
): Promise<PlaylistPrefetch | null> {
  const key = String(id)
  const ready = playlistData.get(key)
  if (ready) return Promise.resolve(ready)
  const running = playlistInflight.get(key)
  if (running) return running

  const task = (async () => {
    try {
      const [detail, songs] = await Promise.all([
        fetchPlaylistDetail(key),
        fetchPlaylistTracks(key, PLAYLIST_LIMIT, 0),
      ])
      const payload = { detail, songs }
      remember(playlistData, key, payload, CACHE_LIMIT)
      preloadCover(detail.coverImgUrl, ['400y400'])
      return payload
    } catch {
      // The click still navigates; the page reports its own error.
      return null
    } finally {
      playlistInflight.delete(key)
    }
  })()
  playlistInflight.set(key, task)
  return task
}

/** Start (or join) the album request. Safe to call on every hover. */
export function ensureAlbumPrefetch(
  id: string | number,
): Promise<AlbumDetail | null> {
  const key = String(id)
  const ready = albumData.get(key)
  if (ready) return Promise.resolve(ready)
  const running = albumInflight.get(key)
  if (running) return running

  const task = (async () => {
    try {
      const detail = await fetchAlbumDetail(key)
      if (!detail) return null
      remember(albumData, key, detail, CACHE_LIMIT)
      preloadCover(detail.picUrl ?? detail.blurPicUrl, ['400y400'])
      return detail
    } catch {
      return null
    } finally {
      albumInflight.delete(key)
    }
  })()
  albumInflight.set(key, task)
  return task
}

/** Consume the prefetched playlist (one navigation only). */
export function takePlaylistPrefetch(
  id: string | number,
): PlaylistPrefetch | null {
  const key = String(id)
  const hit = playlistData.get(key)
  if (!hit) return null
  playlistData.delete(key)
  return hit
}

/** Consume the prefetched album (one navigation only). */
export function takeAlbumPrefetch(id: string | number): AlbumDetail | null {
  const key = String(id)
  const hit = albumData.get(key)
  if (!hit) return null
  albumData.delete(key)
  return hit
}
