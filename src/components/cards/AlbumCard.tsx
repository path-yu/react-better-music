import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ensureAlbumPrefetch } from '../../lib/detailPrefetch'
import { cn } from '../../lib/format'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { ImageWithFallback } from '../common/ImageWithFallback'
import { formatDate } from '../../lib/format'
import type { Album } from '../../types'

interface AlbumCardProps {
  album: Album
  priority?: boolean
  /** Corner chip over the cover, e.g. a "本地" marker. */
  badge?: ReactNode
}

export function AlbumCard({
  album,
  priority = false,
  badge,
}: AlbumCardProps) {
  const { i18n } = useLingui()
  const navigate = useNavigate()
  const year = album.publishTime
    ? formatDate(album.publishTime).slice(0, 4)
    : ''
  const subtitle = album.artist?.name || year
  const [opening, setOpening] = useState(false)
  const hoverTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current)
    }
  }, [])

  const warm = () => {
    if (hoverTimer.current !== null) return
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = null
      void ensureAlbumPrefetch(album.id)
    }, 120)
  }

  const cancelWarm = () => {
    if (hoverTimer.current === null) return
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current = null
  }
  // Resolve the album (cover + tracks) before navigating.
  const open = async () => {
    if (opening) return
    setOpening(true)
    try {
      cancelWarm()
      await Promise.race([
        ensureAlbumPrefetch(album.id),
        new Promise((resolve) => window.setTimeout(resolve, 1500)),
      ])
    } catch {
      // Navigate anyway; the page surfaces its own error state.
    } finally {
      setOpening(false)
    }
    void navigate({ to: '/albums/$id', params: { id: String(album.id) } })
  }

  return (
    <button
      type="button"
      onClick={() => void open()}
      aria-busy={opening || undefined}
      aria-label={i18n._(msg`打开专辑 ${album.name}`)}
      className={cn(
        'apple-card group p-2.5 text-left transition-opacity',
        opening && 'cursor-progress opacity-90',
      )}
      onPointerEnter={warm}
      onPointerLeave={cancelWarm}
      onPointerDown={warm}
      onFocus={() => void ensureAlbumPrefetch(album.id)}
    >
      <div className="album-card-cover relative rounded-[10px]">
        <ImageWithFallback
          src={album.picUrl ?? album.blurPicUrl}
          alt={album.name}
          rounded="rounded-[10px]"
          resize="300y300"
          priority={priority}
          className="aspect-square w-full"
        />
        {badge ? (
          <span className="absolute right-1.5 top-1.5 rounded-full bg-black/45 px-1.5 py-0.5 text-[11px] leading-none text-white backdrop-blur-sm">
            {badge}
          </span>
        ) : null}
      </div>
      <span className="mt-2 line-clamp-2 block min-h-[34px] text-[12px] leading-[1.4] text-ink-2 transition-colors group-hover:text-accent">
        {album.name}
      </span>
      <span className="mt-0.5 block truncate text-[11px] text-ink-4">
        {subtitle}
        {album.size ? (
          <Trans> · {album.size} 首</Trans>
        ) : null}
      </span>
    </button>
  )
}
