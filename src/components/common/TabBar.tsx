import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '../../lib/format'
import { useSettingsStore } from '../../store/settings'

export interface TabBarOption {
  value: string
  label: ReactNode
  disabled?: boolean
  /** Extra data-* attributes, e.g. `data-tag` for imperative scrolling. */
  data?: Record<string, string>
}

export interface TabBarProps {
  value: string
  options: TabBarOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  className?: string
  /** Show left/right arrows instead of silently clipping a long tab row. */
  scrollButtons?: boolean
  /** Lets a caller drive the horizontal scroller (arrows, scrollIntoView). */
  scrollerRef?: RefObject<HTMLDivElement | null>
  /**
   * Visual style. `auto` (default) follows Settings → 标签栏样式; `segmented`
   * forces the macOS segmented control, used by the 最新 MV / 最新音乐 region
   * rows so the two pages always share the same control.
   */
  variant?: 'auto' | 'plain' | 'segmented'
}

/**
 * Shared tab bar with two visual styles from Settings:
 * - `plain` (default): minimal text tabs, only the selected one gets a soft pill.
 * - `segmented`: macOS segmented control with a sliding selected capsule.
 *
 * Used by FilterTabs, darwin Tabs pages, MV area tabs and category tag bars so
 * the setting applies consistently everywhere.
 */
export function TabBar({
  value,
  options,
  onChange,
  ariaLabel,
  className,
  scrollButtons = false,
  scrollerRef,
  variant = 'auto',
}: TabBarProps) {
  const { i18n } = useLingui()
  const tabStyle = useSettingsStore((state) => state.tabStyle)
  const internalScrollerRef = useRef<HTMLDivElement>(null)
  const scroller = scrollerRef ?? internalScrollerRef
  const listRef = useRef<HTMLDivElement>(null)
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [indicator, setIndicator] = useState<{
    left: number
    width: number
  } | null>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const [isScrollable, setIsScrollable] = useState(false)

  useEffect(() => {
    if (!scrollButtons) return
    const element = scroller.current
    if (!element) return

    const update = () => {
      setIsScrollable(element.scrollWidth > element.clientWidth + 1)
      setCanScrollLeft(element.scrollLeft > 1)
      setCanScrollRight(
        element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
      )
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [options.length, scrollButtons, scroller])

  useEffect(() => {
    if (!scrollButtons || !value) return
    scroller.current
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [scrollButtons, value, scroller])

  const selectedIndex = options.findIndex((option) => option.value === value)
  const segmented =
    variant === 'segmented' || (variant === 'auto' && tabStyle === 'segmented')

  // The selected capsule follows the measured trigger width, so long tag rows
  // keep their natural spacing instead of squeezing overlapped labels.
  useLayoutEffect(() => {
    if (!segmented) {
      setIndicator(null)
      return
    }
    const list = listRef.current
    const measure = () => {
      if (!list) return
      const selected = buttonRefs.current[selectedIndex]
      if (!selected) {
        setIndicator(null)
        return
      }
      const listRect = list.getBoundingClientRect()
      const rect = selected.getBoundingClientRect()
      setIndicator({ left: rect.left - listRect.left, width: rect.width })
    }
    measure()
    if (!list) return
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    for (const button of buttonRefs.current.slice(0, options.length)) {
      if (button) observer.observe(button)
    }
    return () => observer.disconnect()
  }, [segmented, selectedIndex, options.length])

  const scrollBy = (amount: number) => {
    scroller.current?.scrollBy({ left: amount, behavior: 'smooth' })
  }

  const tabButtons = options.map((option, index) => {
    const selected = option.value === value
    const disabled = Boolean(option.disabled)
    return (
      <button
        key={option.value}
        ref={(node) => {
          buttonRefs.current[index] = node
        }}
        type="button"
        role="tab"
        aria-selected={selected}
        disabled={disabled}
        onClick={() => onChange(option.value)}
        {...option.data}
        className={cn(
          'pressable relative shrink-0 whitespace-nowrap transition-colors duration-200 disabled:pointer-events-none disabled:opacity-50',
          segmented
            ? cn(
                'z-10 inline-flex h-8 items-center justify-center rounded-full px-3 text-[13px]',
                selected
                  ? 'font-medium text-gray-900 dark:text-white'
                  : 'text-gray-500 hover:text-gray-900 dark:text-white/50 dark:hover:text-white/85',
              )
            : cn(
                'inline-flex h-8 items-center justify-center gap-1.5 rounded-[10px] px-3 text-[13px] font-medium',
                selected
                  ? 'bg-black/[0.06] text-ink-1 dark:bg-white/10 dark:text-white/90'
                  : 'text-ink-3 hover:bg-black/[0.035] hover:text-ink-1 dark:text-white/55 dark:hover:bg-white/5 dark:hover:text-white/85',
              ),
        )}
      >
        {segmented ? (
          option.label
        ) : (
          <span className="relative z-10 inline-flex items-center gap-2">
            {option.label}
          </span>
        )}
      </button>
    )
  })

  return (
    <div
      className={cn('flex min-w-0 max-w-full items-center gap-2', className)}
    >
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
        ref={scroller}
        className={cn(
          'min-w-0 max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          segmented &&
            'h-10 rounded-full bg-black/[0.04] p-1 dark:bg-white/[0.06]',
        )}
      >
        {segmented ? (
          <div
            ref={listRef}
            role="tablist"
            aria-label={ariaLabel}
            className="relative inline-flex h-8 items-center gap-1"
          >
            {indicator ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0 top-0 rounded-full bg-white/[0.96] shadow-sm transition-[left,width] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] dark:bg-white/[0.14]"
                style={{ left: indicator.left, width: indicator.width }}
              />
            ) : null}
            {tabButtons}
          </div>
        ) : (
          <div
            ref={listRef}
            role="tablist"
            aria-label={ariaLabel}
            className="inline-flex h-10 items-center gap-1"
          >
            {tabButtons}
          </div>
        )}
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
