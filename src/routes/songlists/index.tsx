import { useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import {
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
} from 'lucide-react'
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Skeleton,
} from '@pikoloo/darwin-ui'
import { PlaylistCard } from '../../components/cards/PlaylistCard'
import { EmptyState } from '../../components/common/EmptyState'
import { fetchPlaylistTags, fetchTopPlaylists } from '../../api'
import { getArrLast, cn } from '../../lib/format'
import { useDocumentTitle } from '../../lib/title'
import { invalidateApiCache } from '../../lib/http'
import { toast } from '../../lib/toast'
import { TAG_LABELS } from '../../lib/tagLabels'
import type { Playlist } from '../../types'

export const Route = createFileRoute('/songlists/')({
  component: SonglistsPage,
})

/**
 * `/playlist/highquality/tags` returns one flat list. The picker groups it the
 * way a desktop menu would: language/region, genre, then mood/scene/era. Tags
 * the API adds later default to the genre group instead of disappearing.
 */
const CATEGORY_GROUPS = [
  { key: 'language', label: msg`语种` },
  { key: 'style', label: msg`流派与风格` },
  { key: 'scene', label: msg`场景与情绪` },
] as const

const LANGUAGE_TAGS = new Set([
  '华语',
  '欧美',
  '韩语',
  '日语',
  '粤语',
  '小语种',
])

const MOOD_TAGS = new Set([
  '清晨',
  '夜晚',
  '学习',
  '工作',
  '午休',
  '下午茶',
  '地铁',
  '驾车',
  '运动',
  '旅行',
  '散步',
  '酒吧',
  '怀旧',
  '清新',
  '浪漫',
  '伤感',
  '治愈',
  '放松',
  '孤独',
  '感动',
  '兴奋',
  '快乐',
  '安静',
  '思念',
  '影视原声',
  '综艺',
  '儿童',
  '校园',
  '游戏',
  '70后',
  '80后',
  '90后',
  '00后',
  '网络歌曲',
  'KTV',
  '经典',
  '翻唱',
])

/** Local count sort, shared by the initial render and the load-more merge. */
function sortByCount(list: Playlist[], order: 'default' | 'desc' | 'asc') {
  if (order === 'default') return list
  return [...list].sort((a, b) => {
    const difference = (a.playCount ?? 0) - (b.playCount ?? 0)
    return order === 'asc' ? difference : -difference
  })
}

function SonglistsPage() {
  const { i18n } = useLingui()
  useDocumentTitle(i18n._(msg`推荐歌单`))
  const [tags, setTags] = useState<string[]>(['全部'])
  const [activeTag, setActiveTag] = useState('全部')
  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // High-quality playlists are cursor-paginated by their last updateTime.
  // Refresh intentionally advances the cursor instead of requesting page one
  // again, which would always return the same curated set.
  const [cursor, setCursor] = useState<number | undefined>(undefined)
  const [loadingMore, setLoadingMore] = useState(false)
  const [more, setMore] = useState(false)
  const [tagMenuOpen, setTagMenuOpen] = useState(false)
  const [sortMenuOpen, setSortMenuOpen] = useState(false)
  const [sortOrder, setSortOrder] = useState<'default' | 'desc' | 'asc'>(
    'default',
  )
  const [canScrollTagsLeft, setCanScrollTagsLeft] = useState(false)
  const [canScrollTagsRight, setCanScrollTagsRight] = useState(false)
  const tagScrollerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = tagScrollerRef.current
    if (!element) return
    const updateScrollState = () => {
      setCanScrollTagsLeft(element.scrollLeft > 4)
      setCanScrollTagsRight(
        element.scrollLeft + element.clientWidth < element.scrollWidth - 4,
      )
    }
    updateScrollState()
    element.addEventListener('scroll', updateScrollState, { passive: true })
    const observer = new ResizeObserver(updateScrollState)
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', updateScrollState)
      observer.disconnect()
    }
  }, [tags.length])

  const selectTag = (tag: string, closeMenu = false) => {
    setActiveTag(tag)
    setCursor(undefined)
    if (closeMenu) setTagMenuOpen(false)
    const buttons = tagScrollerRef.current?.querySelectorAll<HTMLButtonElement>('[data-tag]')
    buttons?.forEach((button) => {
      if (button.dataset.tag === tag) {
        button.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
      }
    })
  }

  useEffect(() => {
    fetchPlaylistTags()
      .then((list) => setTags(['全部', ...list.map((item) => item.name)]))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setFailed(false)
    setPlaylists([])
    fetchTopPlaylists({ cat: activeTag, limit: 40, before: cursor })
      .then((result) => {
        if (cancelled) return
        // The last cursor page can be empty. Wrap to the first page rather
        // than leaving the recommended list blank.
        if (!result.playlists.length && cursor !== undefined) {
          setCursor(undefined)
          return
        }
        setPlaylists(result.playlists)
        setMore(result.more)
      })
      .catch(() => {
        if (cancelled) return
        setFailed(true)
        toast.error(i18n._(msg`歌单加载失败`))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeTag, attempt, cursor, i18n])

  const retry = () => {
    // /top/playlist is cached for two minutes; a refresh button must bypass it.
    invalidateApiCache(['/top/playlist'])
    const last = getArrLast(playlists)
    setCursor(last?.updateTime)
    setAttempt((value) => value + 1)
  }

  const sortedPlaylists = useMemo(
    () => sortByCount(playlists, sortOrder),
    [playlists, sortOrder],
  )

  const tagLabel = (tag: string) =>
    tag === '全部'
      ? i18n._(msg`全部`)
      : TAG_LABELS[tag]
        ? i18n._(TAG_LABELS[tag])
        : tag

  const tagGroups = useMemo(() => {
    const buckets = {
      language: [] as string[],
      style: [] as string[],
      scene: [] as string[],
    }
    for (const tag of tags) {
      if (tag === '全部') continue
      if (LANGUAGE_TAGS.has(tag)) buckets.language.push(tag)
      else if (MOOD_TAGS.has(tag)) buckets.scene.push(tag)
      else buckets.style.push(tag)
    }
    return CATEGORY_GROUPS.map((group) => ({
      key: group.key,
      label: group.label,
      tags: buckets[group.key],
    })).filter((group) => group.tags.length > 0)
  }, [tags])

  const loadMore = async () => {
    const last = getArrLast(playlists)
    if (!last || loadingMore) return
    setLoadingMore(true)
    try {
      const result = await fetchTopPlaylists({
        cat: activeTag,
        limit: 20,
        before: last.updateTime,
      })
      // Append the cursor page, then re-apply the local count sort so the
      // merge does not silently break the order the user chose.
      setPlaylists((prev) => sortByCount([...prev, ...result.playlists], sortOrder))
      setMore(result.more)
    } catch {
      toast.error(i18n._(msg`加载更多失败`))
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div className="min-w-0">
          <p className="eyebrow">
            <Trans>发现音乐</Trans>
          </p>
          <h1 className="headline-lg mt-1.5">
            <Trans>推荐歌单</Trans>
          </h1>
          <p className="page-subtitle">
            <Trans>编辑精选的华语、欧美与器乐歌单</Trans>
          </p>
        </div>
        <div className="page-header__actions">
          <Popover open={sortMenuOpen} onOpenChange={setSortMenuOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={i18n._(msg`排序歌单`)}
                title={i18n._(msg`排序歌单`)}
                className={cn(
                  'neutral-ghost-button pressable flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]',
                  sortMenuOpen && 'is-open',
                )}
              >
                {sortOrder === 'desc' ? (
                  <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                ) : sortOrder === 'asc' ? (
                  <ArrowUpNarrowWide className="h-3.5 w-3.5" />
                ) : (
                  <ArrowUpDown className="h-3.5 w-3.5" />
                )}
                <Trans>排序</Trans>
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="bottom"
              align="end"
              sideOffset={8}
              className="app-popover tag-sort-popover"
            >
              {(
                [
                  ['default', msg`默认排序`],
                  ['desc', msg`播放量从高到低`],
                  ['asc', msg`播放量从低到高`],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setSortOrder(value)
                    setSortMenuOpen(false)
                  }}
                  className={cn(
                    'tag-sort-option flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-left text-[12px] transition-colors',
                    sortOrder === value && 'is-active',
                  )}
                >
                  {i18n._(label)}
                  {sortOrder === value ? <Check className="h-3.5 w-3.5" /> : null}
                </button>
              ))}
              <p className="mt-1 border-t border-[var(--app-border)] px-2.5 pb-1 pt-2 text-[11px] leading-relaxed text-ink-4">
                <Trans>播放量排序作用于当前已加载的歌单</Trans>
              </p>
            </PopoverContent>
          </Popover>
          <button
            type="button"
            onClick={retry}
            aria-label={i18n._(msg`刷新歌单`)}
            title={i18n._(msg`刷新歌单`)}
            className="neutral-ghost-button pressable flex h-8 w-8 items-center justify-center rounded-full"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="sticky top-0 z-20 mt-5 border-b border-[var(--app-border)] sticky-bar py-2.5 page-bleed">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label={i18n._(msg`向左浏览分类`)}
            disabled={!canScrollTagsLeft}
            onClick={() =>
              tagScrollerRef.current?.scrollBy({ left: -260, behavior: 'smooth' })
            }
            className={cn(
              'neutral-ghost-button pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full max-md:h-9 max-md:w-9',
              !canScrollTagsLeft && 'pointer-events-none opacity-25',
            )}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>

          <div
            ref={tagScrollerRef}
            role="tablist"
            className="tag-scroller inline-flex h-10 min-w-0 flex-1 items-center justify-start gap-0.5 overflow-x-auto rounded-xl border border-black/10 bg-black/5 p-1 text-zinc-800 backdrop-blur-sm [scrollbar-width:none] dark:border-white/10 dark:bg-white/5 dark:text-zinc-200 [&::-webkit-scrollbar]:hidden"
          >
            {tags.map((tag) => {
              const selected = activeTag === tag
              return (
                <button
                  key={tag}
                  type="button"
                  role="tab"
                  data-tag={tag}
                  onClick={() => selectTag(tag)}
                  aria-selected={selected}
                  className="relative inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium outline-none transition-all focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:ring-inset"
                >
                  {selected ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 rounded-lg bg-black/10 dark:bg-white/10"
                    />
                  ) : null}
                  <span className="relative z-10 inline-flex items-center gap-2">
                    {tagLabel(tag)}
                  </span>
                </button>
              )
            })}
          </div>

          <button
            type="button"
            aria-label={i18n._(msg`向右浏览分类`)}
            disabled={!canScrollTagsRight}
            onClick={() =>
              tagScrollerRef.current?.scrollBy({ left: 260, behavior: 'smooth' })
            }
            className={cn(
              'neutral-ghost-button pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-full max-md:h-9 max-md:w-9',
              !canScrollTagsRight && 'pointer-events-none opacity-25',
            )}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>

          <Popover open={tagMenuOpen} onOpenChange={setTagMenuOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  'neutral-ghost-button pressable flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px]',
                  tagMenuOpen && 'is-open',
                )}
              >
                <Trans>更多</Trans>
                <ChevronDown
                  className={cn('h-3 w-3 transition-transform duration-200', tagMenuOpen && 'rotate-180')}
                />
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="bottom"
              align="end"
              sideOffset={8}
              className="app-popover category-popover"
            >
              <div className="category-popover__header">
                <span className="category-popover__title">
                  <Trans>全部分类</Trans>
                </span>
                <button
                  type="button"
                  onClick={() => selectTag('全部', true)}
                  disabled={activeTag === '全部'}
                  className="category-popover__reset"
                >
                  <Trans>重置</Trans>
                </button>
              </div>
              <div className="category-popover__body">
                {tagGroups.map((group) => (
                  <section key={group.key} className="category-popover__group">
                    <p className="category-popover__group-title">
                      {i18n._(group.label)}
                    </p>
                    <div className="category-popover__grid">
                      {group.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => selectTag(tag, true)}
                          aria-pressed={activeTag === tag}
                          className={cn(
                            'category-item',
                            activeTag === tag && 'is-active',
                          )}
                        >
                          {tagLabel(tag)}
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {failed ? (
        <EmptyState
          variant="error"
          title={i18n._(msg`歌单加载失败`)}
          description={i18n._(msg`请检查网络或本地 API 服务后重试`)}
          onRetry={retry}
        />
      ) : loading ? (
        <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {Array.from({ length: 15 }).map((_, index) => (
            <div key={index} className="apple-card p-2.5">
              <Skeleton className="aspect-square w-full rounded-[10px]" />
              <Skeleton className="mt-2 h-3 w-4/5 rounded-full" />
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {sortedPlaylists.map((playlist, index) => (
            <PlaylistCard
              key={`${playlist.id}-${playlist.updateTime ?? ''}`}
              playlist={playlist}
              priority={index < 10}
            />
          ))}
        </div>
      )}

      {!loading && more && (
        <div className="mt-6 flex justify-center">
          <Button
            variant="secondary"
            size="sm"
            className="rounded-full px-5 text-[12px]"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            <Trans>加载更多</Trans>
          </Button>
        </div>
      )}
    </div>
  )
}
