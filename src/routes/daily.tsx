import { useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { CalendarHeart, Play, Shuffle } from 'lucide-react'
import { Button, Skeleton } from '@pikoloo/darwin-ui'
import { SongTable } from '../components/songs/SongTable'
import { EmptyState } from '../components/common/EmptyState'
import { FilterTabs } from '../components/common/FilterTabs'
import {
  fetchAllDailyRecommendSongs,
  fetchRecommendCategoryConfigs,
  fetchRecommendCategorySongs,
  saveRecommendCategoryPreference,
} from '../api'
import { usePlayerStore } from '../store/player'
import { useUserStore } from '../store/user'
import { useDailyRefreshKey } from '../lib/daily'
import { resizedImageUrl } from '../lib/image'
import { useDocumentTitle } from '../lib/title'
import { toast } from '../lib/toast'
import type {
  RecommendCategoryConfig,
  RecommendCategoryTag,
  Song,
} from '../types'

export const Route = createFileRoute('/daily')({
  component: DailyPage,
})

function shuffleSongs(songs: Song[]) {
  const next = [...songs]
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1))
    ;[next[index], next[swap]] = [next[swap], next[index]]
  }
  return next
}

function DailyPage() {
  const { i18n } = useLingui()
  useDocumentTitle(i18n._(msg`每日推荐`))
  const isLogin = useUserStore((state) => state.isLogin)
  const initQueue = usePlayerStore((state) => state.initQueue)
  const [songs, setSongs] = useState<Song[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [mode, setMode] = useState<'daily' | 'style'>('daily')
  const [styleConfigs, setStyleConfigs] = useState<RecommendCategoryConfig[]>([])
  const [styleSongs, setStyleSongs] = useState<Song[]>([])
  const [styleCategoryId, setStyleCategoryId] = useState<number | null>(null)
  const [styleTagId, setStyleTagId] = useState<number | null>(null)
  const [styleLoading, setStyleLoading] = useState(false)
  const [styleLoaded, setStyleLoaded] = useState(false)
  const [styleError, setStyleError] = useState(false)
  const [styleAttempt, setStyleAttempt] = useState(0)
  const refreshKey = useDailyRefreshKey()
  const songsRef = useRef(songs)
  songsRef.current = songs

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    setNow(new Date())
  }, [refreshKey])

  const dateKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
  const day = now.getDate()
  // 「11月」 in Chinese, "November" in English.
  const monthName = new Intl.DateTimeFormat(i18n.locale, { month: 'long' }).format(now)
  const weekday = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.locale, { weekday: 'long' }).format(now),
    [i18n.locale, now],
  )
  const displaySongs = mode === 'style' ? styleSongs : songs
  const activeCategory =
    styleConfigs.find((category) => category.categoryId === styleCategoryId) ??
    styleConfigs[0] ??
    null
  const styleTags: RecommendCategoryTag[] = activeCategory?.tagVOList ?? []
  const cover = displaySongs[0]?.al.picUrl
  const dailyCover = resizedImageUrl(cover, '640y640') ?? cover
  const blurb =
    mode === 'style'
      ? i18n._(msg`根据你选择的风格生成，每天 6:00 更新`)
      : isLogin
        ? i18n._(msg`根据你的音乐口味生成，每天 6:00 更新`)
        : i18n._(msg`大家都在听的好歌，登录后为你专属生成`)

  useEffect(() => {
    let cancelled = false
    const firstLoad = songsRef.current.length === 0
    // A 06:00 refresh should update the list in place instead of flashing the
    // page skeleton over songs that are already on screen.
    if (firstLoad) setLoading(true)
    setFailed(false)
    fetchAllDailyRecommendSongs()
      .then((list) => {
        if (!cancelled) setSongs(list)
      })
      .catch(() => {
        if (!cancelled && firstLoad) setFailed(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [attempt, refreshKey])

  useEffect(() => {
    if (mode !== 'style' || styleLoaded) return
    let cancelled = false
    setStyleLoading(true)
    setStyleError(false)
    Promise.all([fetchRecommendCategoryConfigs(), fetchRecommendCategorySongs()])
      .then(([configs, current]) => {
        if (cancelled) return
        setStyleConfigs(configs)
        setStyleSongs(current.songs)
        const categoryId = current.categoryId ?? configs[0]?.categoryId ?? null
        const category =
          configs.find((item) => item.categoryId === categoryId) ?? configs[0]
        setStyleCategoryId(category?.categoryId ?? null)
        setStyleTagId(
          current.tagId ?? category?.tagVOList[0]?.tagId ?? null,
        )
        setStyleLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setStyleError(true)
      })
      .finally(() => {
        if (!cancelled) setStyleLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [mode, styleAttempt, styleLoaded])

  const applyStyle = async (categoryId: number, tagId: number) => {
    if (styleLoading) return
    const previousCategoryId = styleCategoryId
    const previousTagId = styleTagId
    // Reflect the click immediately; the songs arrive after the preference is
    // saved. Rolling back on failure avoids a selected tab with stale songs.
    setStyleCategoryId(categoryId)
    setStyleTagId(tagId)
    setStyleLoading(true)
    try {
      await saveRecommendCategoryPreference(categoryId, tagId)
      const next = await fetchRecommendCategorySongs()
      setStyleSongs(next.songs)
      setStyleError(false)
    } catch {
      setStyleCategoryId(previousCategoryId)
      setStyleTagId(previousTagId)
      toast.error(i18n._(msg`切换风格失败`))
    } finally {
      setStyleLoading(false)
    }
  }

  const chooseCategory = (value: string) => {
    const categoryId = Number(value)
    const category = styleConfigs.find((item) => item.categoryId === categoryId)
    const firstTag = category?.tagVOList[0]
    if (firstTag) void applyStyle(categoryId, firstTag.tagId)
  }

  const styleTagName = styleTags.find((tag) => tag.tagId === styleTagId)?.tagName
  const dailySource = {
    key: mode === 'style' ? `daily-style-${styleTagId ?? 'all'}` : `daily-${dateKey}`,
    kind: 'daily' as const,
    id: mode === 'style' ? (styleTagId ?? undefined) : dateKey,
    name:
      mode === 'style'
        ? i18n._(msg`风格日推`)
        : i18n._(msg`每日推荐`),
    subtitle:
      mode === 'style'
        ? [activeCategory?.categoryName, styleTagName].filter(Boolean).join(' · ')
        : `${monthName} · ${weekday}`,
    coverUrl: displaySongs[0]?.al.picUrl,
  }

  const playAll = () => {
    if (!displaySongs.length) return
    void initQueue(
      displaySongs,
      0,
      mode === 'style' ? `daily-style-${styleTagId ?? 'all'}` : `daily-${dateKey}`,
      dailySource,
    )
  }

  const playShuffled = () => {
    if (!displaySongs.length) return
    void initQueue(
      shuffleSongs(displaySongs),
      0,
      mode === 'style'
        ? `daily-style-${styleTagId ?? 'all'}-shuffle`
        : `daily-${dateKey}-shuffle`,
      dailySource,
    )
  }

  if (loading) {
    return (
      <div className="page">
        <div className="flex flex-wrap items-end gap-6 border-b border-[var(--app-border)] pb-6">
          <Skeleton className="h-[208px] w-[208px] rounded-[18px]" />
          <div className="flex-1">
            <Skeleton className="h-3 w-20 rounded-full" />
            <Skeleton className="mt-3 h-8 w-[260px] rounded-full" />
            <Skeleton className="mt-3 h-3 w-[300px] rounded-full" />
            <Skeleton className="mt-5 h-9 w-[220px] rounded-full" />
          </div>
        </div>
        <div className="mt-6 space-y-2">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-12 w-full rounded-[10px]" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <div className="flex flex-wrap items-end gap-6 border-b border-[var(--app-border)] pb-6">
        <div className="relative h-[208px] w-[208px] shrink-0 overflow-hidden rounded-[18px] bg-[#3a3a40] artwork-shadow">
          {dailyCover ? (
            <img
              src={dailyCover}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 h-full w-full scale-110 object-cover blur-[2px]"
            />
          ) : null}
          <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/10 to-transparent" />
          <div className="absolute bottom-4 left-4 text-white">
            <span className="block text-[84px] font-light leading-[0.9] tracking-[-0.06em] tabular-nums">
              {day}
            </span>
            <span className="mt-1 block text-[12px] font-semibold text-white/85">
              {monthName} · {weekday}
            </span>
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[12px] font-semibold text-accent">
            <CalendarHeart className="h-3.5 w-3.5" />
            <Trans>每日推荐</Trans>
          </p>
          <h1 className="headline-lg mt-1.5">
            <Trans>每日歌曲推荐</Trans>
          </h1>
          <p className="page-subtitle">
            <Trans>{displaySongs.length} 首</Trans>
            <span className="mx-1.5 text-ink-4">·</span>
            {blurb}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              className="pressable rounded-full px-4 text-[13px]"
              onClick={playAll}
              disabled={!displaySongs.length}
            >
              <Play className="mr-1.5 h-3.5 w-3.5 fill-current" />
              <Trans>播放全部</Trans>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="pressable rounded-full px-4 text-[13px]"
              // Darwin's dark: text class can lose to its base text colour;
              // the app ink token follows the active theme reliably.
              style={{ color: 'var(--ink-1)' }}
              onClick={playShuffled}
              disabled={!displaySongs.length}
            >
              <Shuffle className="mr-1.5 h-3.5 w-3.5" />
              <Trans>随机播放</Trans>
            </Button>
          </div>
          <FilterTabs
            className="mt-4"
            value={mode}
            ariaLabel={i18n._(msg`每日推荐类型`)}
            options={[
              { value: 'daily', label: i18n._(msg`每日推荐`) },
              { value: 'style', label: i18n._(msg`风格日推`) },
            ]}
            onChange={(value) => setMode(value as 'daily' | 'style')}
          />
        </div>
      </div>

      {mode === 'style' ? (
        <div className="mt-4 rounded-[14px] border border-[var(--app-border)] bg-white/45 p-3 dark:bg-white/5">
          {styleError && !styleConfigs.length ? (
            <div className="flex items-center justify-between gap-3">
              <p className="text-[12px] text-ink-3">
                <Trans>风格推荐加载失败</Trans>
              </p>
              <Button
                variant="secondary"
                size="sm"
                className="rounded-full"
                onClick={() => setStyleAttempt((value) => value + 1)}
              >
                <Trans>重新加载</Trans>
              </Button>
            </div>
          ) : styleLoading && !styleConfigs.length ? (
            <div className="flex gap-2">
              <Skeleton className="h-10 w-36 rounded-xl" />
              <Skeleton className="h-10 w-64 rounded-xl" />
            </div>
          ) : (
            <div aria-busy={styleLoading}>
              <FilterTabs
                value={styleCategoryId ? String(styleCategoryId) : ''}
                ariaLabel={i18n._(msg`风格分类`)}
                options={styleConfigs.map((category) => ({
                  value: String(category.categoryId),
                  label: category.categoryName,
                }))}
                onChange={chooseCategory}
              />
              {styleTags.length ? (
                <FilterTabs
                  className="mt-2"
                  value={styleTagId ? String(styleTagId) : ''}
                  ariaLabel={i18n._(msg`风格标签`)}
                  scrollButtons
                  options={styleTags.map((tag) => ({
                    value: String(tag.tagId),
                    label: tag.tagName,
                  }))}
                  onChange={(value) => {
                    if (!styleCategoryId) return
                    void applyStyle(styleCategoryId, Number(value))
                  }}
                />
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      <div className="mt-3">
        {mode === 'daily' && failed ? (
          <EmptyState
            title={i18n._(msg`每日推荐加载失败`)}
            action={
              <Button
                variant="secondary"
                size="sm"
                className="rounded-full"
                onClick={() => setAttempt((value) => value + 1)}
              >
                <Trans>重新加载</Trans>
              </Button>
            }
          />
        ) : mode === 'style' && styleLoading && !styleSongs.length ? (
          <div className="space-y-2">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-12 w-full rounded-[10px]" />
            ))}
          </div>
        ) : (
          <SongTable
            songs={displaySongs}
            source={dailySource}
            playlistId={
              mode === 'style'
                ? `daily-style-${styleTagId ?? 'all'}`
                : `daily-${dateKey}`
            }
            emptyText={
              mode === 'style'
                ? i18n._(msg`该风格暂无推荐歌曲`)
                : i18n._(msg`今日暂无推荐歌曲`)
            }
          />
        )}
      </div>
    </div>
  )
}
