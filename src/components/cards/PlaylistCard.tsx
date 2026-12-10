import { useNavigate } from '@tanstack/react-router'
import { Play } from 'lucide-react'
import { ImageWithFallback } from '../common/ImageWithFallback'
import { formatNumber } from '../../lib/format'
import type { Playlist } from '../../types'

interface PlaylistCardProps {
  playlist: Playlist
  priority?: boolean
}

export function PlaylistCard({ playlist, priority }: PlaylistCardProps) {
  const navigate = useNavigate()

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => void navigate({ to: '/songlists/$id', params: { id: String(playlist.id) } })}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          void navigate({ to: '/songlists/$id', params: { id: String(playlist.id) } })
        }
      }}
      className="group flex cursor-pointer flex-col gap-2.5 text-left"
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
