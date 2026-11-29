import { useEffect, useRef, useState, type ReactNode } from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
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
  scrollButtons = false,
}: {
  value: string
  options: FilterTabsOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  className?: string
  /** Show left/right arrows instead of silently clipping a long tag row. */
  scrollButtons?: boolean
}) {
  const { i18n } = useLingui()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const [isScrollable, setIsScrollable] = useState(false)

  useEffect(() => {
    if (!scrollButtons) return
    const scroller = scrollerRef.current
    if (!scroller) return

    const update = () => {
      setIsScrollable(scroller.scrollWidth > scroller.clientWidth + 1)
      setCanScrollLeft(scroller.scrollLeft > 1)
      setCanScrollRight(
        scroller.scrollLeft + scroller.clientWidth <
          scroller.scrollWidth - 1,
      )
    }
    update()
    scroller.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [options.length, scrollButtons])

  useEffect(() => {
    if (!scrollButtons || !value) return
    scrollerRef.current
      ?.querySelector<HTMLElement>('[data-filter-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [scrollButtons, value])

  const scrollBy = (amount: number) => {
    scrollerRef.current?.scrollBy({ left: amount, behavior: 'smooth' })
  }

  return (
    <div className={cn('flex min-w-0 max-w-full items-center gap-2', className)}>
      {scrollButtons && isScrollable ? (
        <button
          type="button"
          aria-label={i18n._(msg`向左浏览分类`)}
          disabled={!canScrollLeft}
          onClick={() => scrollBy(-240)}
          className={cn(
            'neutral-ghost-button pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
            !canScrollLeft && 'pointer-events-none opacity-25',
          )}
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      ) : null}

      <div
        ref={scrollerRef}
        className="min-w-0 max-w-full flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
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
                data-filter-selected={selected}
                aria-selected={selected}
                onClick={() => onChange(option.value)}
                className="relative inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium outline-none transition-all focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:ring-inset"
              >
                {selected ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 rounded-lg bg-black/10 dark:bg-white/10"
                  />
                ) : null}
                <span className="relative z-10 inline-flex items-center gap-2">
                  {option.label}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {scrollButtons && isScrollable ? (
        <button
          type="button"
          aria-label={i18n._(msg`向右浏览分类`)}
          disabled={!canScrollRight}
          onClick={() => scrollBy(240)}
          className={cn(
            'neutral-ghost-button pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
            !canScrollRight && 'pointer-events-none opacity-25',
          )}
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  )
}
