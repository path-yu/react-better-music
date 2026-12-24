import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { TabBar } from '../components/common/TabBar'
import { SongTable } from '../components/songs/SongTable'
import { PlayAllButton } from '../components/songs/PlayAllButton'
import { fetchNewSongs } from '../api'
import { useDocumentTitle } from '../lib/title'
import { toast } from '../lib/toast'
import type { Song } from '../types'

export const Route = createFileRoute('/latest-music')({
  component: LatestMusicPage,
})

const TYPES = [
  { value: 0, label: msg`全部` },
  { value: 7, label: msg`华语` },
  { value: 96, label: msg`欧美` },
  { value: 8, label: msg`日本` },
  { value: 16, label: msg`韩国` },
] as const

type NewSongType = (typeof TYPES)[number]['value']

function LatestMusicPage() {
  const { i18n } = useLingui()
  useDocumentTitle(i18n._(msg`最新音乐`))
  const [type, setType] = useState<NewSongType>(0)
  const [songs, setSongs] = useState<Song[]>([])
  const [loading, setLoading] = useState(true)
  // The glass header is sticky and grows when its action row wraps on narrow
  // windows; the table header sticks directly under it.
  const headerRef = useRef<HTMLDivElement>(null)
  const [stickyTop, setStickyTop] = useState(113)

  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header) return
    const measure = () =>
      setStickyTop(Math.round(header.getBoundingClientRect().height))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchNewSongs(type)
      .then((list) => {
        if (!cancelled) setSongs(list)
      })
      .catch(() => {
        if (!cancelled) toast.error(i18n._(msg`新歌加载失败`))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [type, i18n])

  return (
    <div className="page pt-0 pb-6">
      {/* Same glass header as 最新 MV: title + actions on one row, the region
          segmented control tucked under it, no eyebrow or subtitle. */}
      <div
        ref={headerRef}
        className="page-bleed sticky-bar sticky top-0 z-20 border-b border-black/[0.05] pb-3 pt-4 dark:border-white/10"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="text-[28px] font-bold leading-none tracking-[-0.03em] text-ink-1 dark:text-white/90">
            <Trans>最新音乐</Trans>
          </h1>
          <PlayAllButton
            songs={songs}
            playlistId={`top-song-${type}`}
            source={{
              key: `top-song-${type}`,
              kind: 'latest',
              id: type,
              name: i18n._(msg`最新音乐`),
              subtitle: i18n._(
                TYPES.find((item) => item.value === type)?.label ??
                  msg`最新音乐`,
              ),
              coverUrl: songs[0]?.al.picUrl,
            }}
          />
        </div>

        <div className="mt-3 flex items-center gap-2">
          <TabBar
            variant="segmented"
            value={String(type)}
            ariaLabel={i18n._(msg`地区`)}
            options={TYPES.map((item) => ({
              value: String(item.value),
              label: i18n._(item.label),
            }))}
            onChange={(value) => setType(Number(value) as NewSongType)}
          />
        </div>
      </div>

      <div className="mt-4">
        <SongTable
          className="song-table--latest"
          songs={songs}
          playlistId={`top-song-${type}`}
          source={{
            key: `top-song-${type}`,
            kind: 'latest',
            id: type,
            name: i18n._(msg`最新音乐`),
            subtitle: i18n._(
              TYPES.find((item) => item.value === type)?.label ?? msg`最新音乐`,
            ),
            coverUrl: songs[0]?.al.picUrl,
          }}
          loading={loading}
          emptyText={i18n._(msg`暂无新歌`)}
          stickyTop={stickyTop}
        />
      </div>
    </div>
  )
}
