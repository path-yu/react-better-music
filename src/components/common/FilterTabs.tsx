import type { ReactNode } from 'react'
import { cn } from '../../lib/format'

export interface FilterTabsOption {
  value: string
  label: ReactNode
}

/**
 * Segmented tabs for filters. darwin-ui's Tabs hard-codes
 * `layoutId="active-tab"`, so multiple filter groups on one page fight over
 * the same animated pill. This keeps the same visual language while giving
 * every group its own selected state.
 */
export function FilterTabs({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: {
  value: string
  options: FilterTabsOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  className?: string
}) {
  return (
    <div className={cn('max-w-full overflow-x-auto', className)}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className="inline-flex h-10 items-center justify-center gap-0.5 rounded-xl border border-black/10 bg-black/5 p-1 text-zinc-800 backdrop-blur-sm dark:border-white/10 dark:bg-white/5 dark:text-zinc-200"
      >
        {options.map((option) => {
          const selected = option.value === value
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onChange(option.value)}
              className="relative inline-flex items-center justify-center whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium outline-none transition-all focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:ring-inset"
            >
              {selected ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 rounded-lg bg-black/10 dark:bg-white/10"
                />
              ) : null}
              <span className="relative z-10 inline-flex items-center gap-2">{option.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
