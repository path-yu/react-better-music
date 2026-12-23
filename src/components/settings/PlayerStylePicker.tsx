import { useLingui } from '@lingui/react'
import { Check } from 'lucide-react'
import {
  PLAYER_STYLE_OPTIONS,
  useSettingsStore,
  type PlayerStyle,
} from '../../store/settings'
import { cn } from '../../lib/format'
import deckArt from '../../assets/retro/deck.png'
import cassetteArt from '../../assets/retro/cassette.png'

export function PlayerStylePicker() {
  const { i18n } = useLingui()
  const playerStyle = useSettingsStore((state) => state.playerStyle)
  const setPlayerStyle = useSettingsStore((state) => state.setPlayerStyle)

  return (
    <div className="mt-3 grid w-full grid-cols-3 gap-3" role="radiogroup">
      {PLAYER_STYLE_OPTIONS.map((option) => {
        const selected = playerStyle === option.value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => setPlayerStyle(option.value as PlayerStyle)}
            className={cn(
              'group relative flex w-full flex-col rounded-[14px] border p-3 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 focus-visible:ring-offset-2',
              selected
                ? 'border-black/[0.08] bg-white/70 shadow-sm dark:border-white/[0.12] dark:bg-white/[0.07]'
                : 'border-black/[0.06] bg-black/[0.02] hover:border-black/[0.1] hover:bg-black/[0.04] dark:border-white/[0.08] dark:bg-white/[0.03] dark:hover:border-white/[0.14] dark:hover:bg-white/[0.06]',
            )}
          >
            <StylePreview style={option.value as PlayerStyle} selected={selected} />
            <span
              className={cn(
                'mt-2 block text-center text-[12px] leading-none transition-colors duration-200',
                selected
                  ? 'font-medium text-ink-1 dark:text-white'
                  : 'font-normal text-ink-3 dark:text-white/55',
              )}
            >
              {i18n._(option.label)}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function StylePreview({
  style,
  selected,
}: {
  style: PlayerStyle
  selected: boolean
}) {
  return (
    <div
      className={cn(
        'relative mx-auto aspect-[3/2] w-full max-w-[168px] overflow-hidden rounded-[10px] transition-shadow duration-200',
        style === 'cover'
          ? 'bg-gradient-to-br from-[#e0f2fe] via-[#e0e7ff] to-[#fce7f3] dark:from-[#162131] dark:via-[#1e1d35] dark:to-[#2a1726]'
          : 'bg-gradient-to-br from-zinc-100 via-white to-zinc-100 dark:from-white/[0.06] dark:via-white/[0.04] dark:to-white/[0.02]',
        selected
          ? 'ring-2 ring-blue-500/75 ring-offset-2 ring-offset-white dark:ring-blue-400/80 dark:ring-offset-[#1c1c1e]'
          : 'ring-1 ring-black/[0.05] dark:ring-white/[0.06]',
      )}
    >
      {style === 'cover' ? <CoverPreview /> : null}
      {style === 'vinyl' ? <ArtworkPreview src={deckArt} /> : null}
      {style === 'cassette' ? <ArtworkPreview src={cassetteArt} /> : null}
      {selected ? (
        <span className="absolute right-1.5 top-1.5 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-blue-500 text-white shadow-sm ring-2 ring-white/80 dark:ring-zinc-900/80">
          <Check className="h-2.5 w-2.5" strokeWidth={2.6} />
        </span>
      ) : null}
    </div>
  )
}

/** Soft three-colour cover block with faint title and lyric placeholder lines. */
function CoverPreview() {
  return (
    <div
      className="flex h-full w-full items-center gap-2.5 px-3"
      aria-hidden="true"
    >
      <div className="aspect-square h-[52%] max-h-[58px] shrink-0 rounded-[10px] bg-gradient-to-br from-sky-300 via-indigo-300 to-rose-300 shadow-[0_5px_12px_-7px_rgba(30,64,175,0.45)] dark:from-sky-500/70 dark:via-indigo-500/70 dark:to-rose-500/70" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="space-y-1">
          <span className="block h-1.5 w-3/4 rounded-full bg-black/[0.16] dark:bg-white/[0.22]" />
          <span className="block h-1 w-1/2 rounded-full bg-black/[0.07] dark:bg-white/[0.12]" />
        </div>
        <div className="space-y-1 pt-1">
          <span className="block h-1 w-[86%] rounded-full bg-black/[0.07] dark:bg-white/[0.1]" />
          <span className="block h-1 w-[62%] rounded-full bg-black/[0.05] dark:bg-white/[0.07]" />
          <span className="block h-1 w-[42%] rounded-full bg-black/[0.04] dark:bg-white/[0.06]" />
        </div>
      </div>
    </div>
  )
}

/** Uses the real artwork as a soft blurred backdrop plus a crisp contained icon. */
function ArtworkPreview({ src }: { src: string }) {
  return (
    <div className="absolute inset-0" aria-hidden="true">
      <img
        src={src}
        alt=""
        draggable={false}
        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-35 blur-md dark:opacity-25"
      />
      <div className="absolute inset-0 bg-gradient-to-b from-white/20 via-transparent to-black/[0.06] dark:from-white/[0.03] dark:to-black/20" />
      <img
        src={src}
        alt=""
        draggable={false}
        className="relative mx-auto h-full w-auto max-w-full object-contain p-3.5 drop-shadow-[0_4px_10px_rgba(0,0,0,0.25)]"
      />
    </div>
  )
}
