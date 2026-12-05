import { useNavigate } from '@tanstack/react-router'
import { cn } from '../../lib/format'
import { usePlayerStore } from '../../store/player'
import type { Artist } from '../../types'

interface ArtistLinksProps {
  artists?: Artist[] | null
  className?: string
}

export function ArtistLinks({ artists, className }: ArtistLinksProps) {
  const navigate = useNavigate()

  /**
   * The full-screen player and the queue sheet close themselves when the route
   * changes, but clicking the artist that is *already* the current route
   * changes nothing — the player page then stayed on top of the artist page.
   * Dismiss them here so every artist click actually lands on the artist page.
   */
  const leaveOverlays = () => {
    const player = usePlayerStore.getState()
    if (player.showNowPlaying) player.toggleNowPlaying(false)
    if (player.showQueue) player.toggleQueue(false)
  }

  if (!artists?.length) return null

  return (
    <span className={className}>
      {artists.map((artist, index) => (
        <span key={`${artist.id}-${index}`}>
          {index > 0 ? <span className="opacity-40"> / </span> : null}
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              leaveOverlays()
              void navigate({ to: '/artist/$id', params: { id: String(artist.id) } })
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              'cursor-pointer rounded-[6px] text-left transition-colors hover:text-accent hover:underline',
            )}
          >
            {artist.name}
          </button>
        </span>
      ))}
    </span>
  )
}
