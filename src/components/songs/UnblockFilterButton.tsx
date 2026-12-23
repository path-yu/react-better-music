import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { ListFilter } from 'lucide-react'
import { cn } from '../../lib/format'

/**
 * Toggle that narrows a song list to the rows NetEase cannot play directly
 * (no license, or another edition only) — the ones worth resolving through
 * `/song/url/match`.
 */
export function UnblockFilterButton({
  count,
  active,
  onToggle,
}: {
  /** `null` while the full song list is still loading. */
  count: number | null
  active: boolean
  onToggle: () => void
}) {
  const { i18n } = useLingui()
  // Nothing to switch to: showing a dead “可换源 0” chip only adds noise to
  // the toolbar. An active filter stays visible (and clickable) so the user
  // can still turn it off when the list has no unblockable rows left.
  if (count === 0 && !active) return null

  return (
    <button
      type="button"
      aria-pressed={active}
      aria-busy={count === null}
      title={i18n._(msg`只显示无版权或其它版本可播的歌曲`)}
      onClick={onToggle}
      className={cn(
        'pressable flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
        active
          ? 'border-accent/40 bg-accent/10 text-accent'
          : 'border-black/8 bg-white/60 text-ink-3 hover:bg-black/4 hover:text-ink-2 dark:border-white/10 dark:bg-white/6 dark:text-white/60 dark:hover:bg-white/10',
      )}
    >
      <ListFilter className="h-3.5 w-3.5" />
      <span>
        {active ? <Trans>仅看可换源</Trans> : <Trans>可换源</Trans>}
      </span>
      <span className="inline-flex min-w-[2ch] items-center justify-end">
        {count === null ? (
          <span
            aria-hidden="true"
            className="h-3 w-4 animate-pulse rounded-full bg-current opacity-25"
          />
        ) : (
          <span className="tabular-nums">{count}</span>
        )}
      </span>
    </button>
  )
}
