import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { Check, ChevronDown } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Skeleton,
} from '@pikoloo/darwin-ui'
import { MvCard } from '../components/cards/MvCard'
import { EmptyState } from '../components/common/EmptyState'
import { Pager } from '../components/common/Pager'
import { SearchInput } from '../components/common/SearchInput'
import { fetchMvList, searchMvList } from '../api'
import { cn } from '../lib/format'
import { useDocumentTitle } from '../lib/title'
import { toast } from '../lib/toast'
import type { Mv } from '../types'

export const Route = createFileRoute('/latest-mv')({
  component: LatestMvPage,
})

const AREAS = ['全部', '内地', '港台', '欧美', '日本', '韩国']
const TYPES = ['全部', '官方版', '现场版', '原生', '网易出品']
const ORDERS = ['最热', '最新', '上升最快']
const PAGE_SIZE = 24

/** Values are sent to the API as-is; only the button labels are translated. */
const FILTER_LABELS: Record<string, MessageDescriptor> = {
  全部: msg`全部`,
  内地: msg`内地`,
  港台: msg`港台`,
  欧美: msg`欧美`,
  日本: msg`日本`,
  韩国: msg`韩国`,
  官方版: msg`官方版`,
  现场版: msg`现场版`,
  原生: msg`原生`,
  网易出品: msg`网易出品`,
  最热: msg`最热`,
  最新: msg`最新`,
  上升最快: msg`上升最快`,
}

function LatestMvPage() {
  const { i18n } = useLingui()
  useDocumentTitle(i18n._(msg`最新 MV`))
  const [area, setArea] = useState('全部')
  const [type, setType] = useState('全部')
  const [order, setOrder] = useState('最热')
  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(1)
  const [list, setList] = useState<Mv[]>([])
  const [loading, setLoading] = useState(true)

  // Typing should not fire a request per keystroke; Enter applies immediately.
  useEffect(() => {
    const next = keyword.trim()
    if (next === appliedKeyword) return
    const timer = window.setTimeout(() => {
      setAppliedKeyword(next)
      setPage(1)
    }, 280)
    return () => window.clearTimeout(timer)
  }, [keyword, appliedKeyword])

  const searching = appliedKeyword.length > 0

  useEffect(() => {
    const controller = new AbortController()
    let cancelled = false
    setLoading(true)
    const request = searching
      ? searchMvList(
          {
            keywords: appliedKeyword,
            limit: PAGE_SIZE,
            offset: (page - 1) * PAGE_SIZE,
          },
          controller.signal,
        )
      : fetchMvList(
          {
            area,
            type,
            order,
            limit: PAGE_SIZE,
            offset: (page - 1) * PAGE_SIZE,
          },
          controller.signal,
        )
    request
      .then((result) => {
        if (cancelled) return
        // Without a total count the next page is speculative; if it turns out
        // to be empty, step back instead of leaving the user on a blank page.
        if (!result.list.length && page > 1) {
          setPage(page - 1)
          return
        }
        setList(result.list)
        setPageCount(
          result.count
            ? Math.max(1, Math.ceil(result.count / PAGE_SIZE))
            : result.list.length === PAGE_SIZE
              ? page + 1
              : page,
        )
      })
      .catch(() => {
        if (!cancelled) toast.error(i18n._(msg`MV 加载失败`))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [area, type, order, page, searching, appliedKeyword, i18n])

  const changeFilter = (setter: (value: string) => void, value: string) => {
    setter(value)
    setPage(1)
    document.querySelector('.apple-content')?.scrollTo({ top: 0 })
  }

  return (
    <div className="page pt-0">
      <div className="page-bleed sticky top-0 z-20 border-b border-black/[0.05] bg-white/75 pb-3 pt-4 backdrop-blur-xl dark:border-white/10 dark:bg-zinc-900/70">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="text-[28px] font-bold leading-none tracking-[-0.03em] text-ink-1 dark:text-white/90">
            <Trans>最新 MV</Trans>
          </h1>
          <SearchInput
            value={keyword}
            onChange={setKeyword}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              setAppliedKeyword(keyword.trim())
              setPage(1)
            }}
            placeholder={i18n._(msg`搜索 MV、歌手`)}
            wrapperClassName="w-[260px] max-sm:w-full"
          />
        </div>

        {!searching ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <AreaSegmented
              value={area}
              onChange={(value) => changeFilter(setArea, value)}
            />
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <FilterDropdown
                label={msg`类型`}
                options={TYPES}
                value={type}
                align="start"
                onChange={(value) => changeFilter(setType, value)}
              />
              <FilterDropdown
                label={msg`排序`}
                options={ORDERS}
                value={order}
                align="end"
                onChange={(value) => changeFilter(setOrder, value)}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-4">
        {loading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
            {Array.from({ length: 12 }).map((_, index) => (
              <div key={index}>
                <Skeleton className="aspect-video w-full rounded-[14px]" />
                <Skeleton className="mt-2 h-3 w-3/5 rounded-full" />
                <Skeleton className="mt-1.5 h-2.5 w-2/5 rounded-full" />
              </div>
            ))}
          </div>
        ) : list.length ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
            {list.map((mv, index) => (
              <MvCard key={mv.id} mv={mv} priority={index < 4} />
            ))}
          </div>
        ) : (
          <EmptyState
            title={
              searching
                ? i18n._(msg`没有找到相关 MV`)
                : i18n._(msg`暂无 MV`)
            }
          />
        )}
      </div>

      <Pager page={page} pageCount={pageCount} onChange={setPage} className="mt-6" />
    </div>
  )
}

/** macOS-style segmented control for the primary area filter. */
function AreaSegmented({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const { i18n } = useLingui()
  const selectedIndex = Math.max(0, AREAS.indexOf(value))

  return (
    <div className="max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div
        role="tablist"
        aria-label={i18n._(msg`地区`)}
        className="relative inline-grid grid-flow-col auto-cols-fr rounded-full bg-black/[0.04] p-1 dark:bg-white/[0.06]"
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-1 left-1 top-1 rounded-full bg-white shadow-sm transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] dark:bg-white/[0.14]"
          style={{
            width: `calc((100% - 0.5rem) / ${AREAS.length})`,
            transform: `translateX(${selectedIndex * 100}%)`,
          }}
        />
        {AREAS.map((option) => {
          const selected = option === value
          return (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onChange(option)}
              className={cn(
                'pressable relative z-10 h-7 whitespace-nowrap rounded-full px-3 text-[12px] transition-colors duration-200',
                selected
                  ? 'font-medium text-gray-900 dark:text-white'
                  : 'text-gray-500 hover:text-gray-900 dark:text-white/50 dark:hover:text-white/85',
              )}
            >
              {FILTER_LABELS[option] ? i18n._(FILTER_LABELS[option]) : option}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Compact capsule trigger with a translucent glass dropdown panel. */
function FilterDropdown({
  label,
  options,
  value,
  align = 'end',
  onChange,
}: {
  label: MessageDescriptor
  options: string[]
  value: string
  /** Edge of the trigger the panel is anchored to; keeps it on-screen. */
  align?: 'start' | 'end'
  onChange: (value: string) => void
}) {
  const { i18n } = useLingui()
  const labelText = i18n._(label)
  const valueLabel = FILTER_LABELS[value] ? i18n._(FILTER_LABELS[value]) : value

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${labelText}: ${valueLabel}`}
          className="pressable flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-black/[0.04] px-3.5 text-[12px] text-ink-3 transition-colors hover:bg-black/[0.07] hover:text-ink-1 dark:bg-white/[0.06] dark:text-white/55 dark:hover:bg-white/[0.1] dark:hover:text-white/85"
        >
          <span>{labelText}</span>
          <span className="font-medium text-ink-1 dark:text-white/90">
            {valueLabel}
          </span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        glass
        align={align}
        side="bottom"
        sideOffset={6}
        className={cn(
          'min-w-[150px]',
          align === 'end' && 'mv-dropdown-menu',
        )}
      >
        {options.map((option) => {
          const selected = option === value
          return (
            <DropdownMenuItem key={option} onSelect={() => onChange(option)}>
              <span className="flex w-full items-center justify-between gap-3">
                <span>
                  {FILTER_LABELS[option] ? i18n._(FILTER_LABELS[option]) : option}
                </span>
                {selected ? <Check className="h-3.5 w-3.5" /> : null}
              </span>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
