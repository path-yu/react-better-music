import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ensurePlaylistPrefetch } from '../../lib/detailPrefetch'
import { Play } from 'lucide-react'
import { ImageWithFallback } from '../common/ImageWithFallback'
import { cn, formatNumber } from '../../lib/format'
import type { Playlist } from '../../types'

interface PlaylistCardProps {
  playlist: Playlist
  priority?: boolean
}

export function PlaylistCard({ playlist, priority }: PlaylistCardProps) {
  const navigate = useNavigate()
  const [opening, setOpening] = useState(false)
  const hoverTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current)
    }
  }, [])

  // Hover intent: 120ms of resting on the card starts the request. The click
  // below joins that same promise, so it usually resolves instantly.
  const warm = () => {
    if (hoverTimer.current !== null) return
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = null
      void ensurePlaylistPrefetch(playlist.id)
    }, 120)
  }

  const cancelWarm = () => {
    if (hoverTimer.current === null) return
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current = null
  }
  // Resolve the detail payload (and its 400px artwork) before navigating, so
  // the page opens fully rendered instead of painting a skeleton first.
  const open = async () => {
    if (opening) return
    setOpening(true)
    try {
      cancelWarm()
      // Joins the hover request if it is still running; never blocks the click
      // for more than 1.5s.
      await Promise.race([
        ensurePlaylistPrefetch(playlist.id),
        new Promise((resolve) => window.setTimeout(resolve, 1500)),
      ])
    } catch {
      // A failed prefetch still navigates; the page reports its own error.
    } finally {
      setOpening(false)
    }
    void navigate({
      to: '/songlists/$id',
      params: { id: String(playlist.id) },
    })
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => void open()}
      aria-busy={opening || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          void open()
        }
      }}
      className={cn(
        'group flex cursor-pointer flex-col gap-2.5 text-left transition-opacity',
        opening && 'cursor-progress opacity-90',
      )}
      onPointerEnter={warm}
      onPointerLeave={cancelWarm}
      onPointerDown={warm}
      onFocus={() => void ensurePlaylistPrefetch(playlist.id)}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-[10px] shadow-[0_1px_2px_rgba(0,0,0,0.06),0_4px_14px_-6px_rgba(0,0,0,0.18)] transition-shadow duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:shadow-[0_2px_4px_rgba(0,0,0,0.08),0_14px_30px_-10px_rgba(0,0,0,0.28)]">
        <ImageWithFallback
          src={playlist.coverImgUrl}
          alt={playlist.name}
          rounded="rounded-[10px]"
          resize="200y200"
          priority={priority}
          className="h-full w-full transform-gpu transition-transform duration-[650ms] ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.035] motion-reduce:transform-none"
        />
        <div className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/[0.38] px-2 py-[3px] text-[11px] text-white backdrop-blur-[8px]">
          <Play className="h-3 w-3 fill-current" />
          {formatNumber(playlist.playCount)}
        </div>
      </div>
      {/* Top-aligned text: the title takes only the lines it needs and the
          creator sits 4px below it. A fixed two-line title box left a visible
          gap under one-line titles. */}
      <div className="flex flex-col gap-1">
        <p className="line-clamp-2 text-[13px] font-medium leading-5 text-ink-1 transition-colors duration-300 group-hover:text-accent">
          {playlist.name}
        </p>
        {playlist.creator?.nickname ? (
          <p className="truncate text-[12px] text-ink-4">
            {playlist.creator.nickname}
          </p>
        ) : null}
      </div>
    </div>
  )
}
