import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { History, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { SearchInput } from '../components/common/SearchInput'
import { SongTable } from '../components/songs/SongTable'
import { PlayAllButton } from '../components/songs/PlayAllButton'
import { EmptyState } from '../components/common/EmptyState'
import { fetchRecentSongs } from '../api'
import { useUserStore } from '../store/user'
import { useLocalLibraryStore } from '../store/localLibrary'
import { matchesKeyword } from '../lib/format'
import { useDocumentTitle } from '../lib/title'
import type { Song } from '../types'

export const Route = createFileRoute('/recent')({
  component: RecentSongsPage,
})

function RecentSongsPage() {
  const { i18n } = useLingui()
  useDocumentTitle(i18n._(msg`最近播放`))
  const isLogin = useUserStore((state) => state.isLogin)
  const localRecent = useLocalLibraryStore((state) => state.recent)
  const removeRecent = useLocalLibraryStore((state) => state.removeRecent)
  const clearRecent = useLocalLibraryStore((state) => state.clearRecent)
  const [songs, setSongs] = useState<Song[]>([])
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  // A successful scrobble reaches the API first; NetEase may expose the recent
  // list a moment later. Refresh after a short delay when this page is open.
  useEffect(() => {
    let timer = 0
    const refresh = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setAttempt((value) => value + 1), 1_200)
    }
    window.addEventListener('qimiao:scrobble', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('qimiao:scrobble', refresh)
    }
  }, [])

  useEffect(() => {
    if (!isLogin) {
      setSongs([])
      setLoading(false)
      setFailed(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setFailed(false)
    fetchRecentSongs(100)
      .then((list) => {
        if (!cancelled) setSongs(list)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isLogin, attempt])

  const displaySongs = isLogin
    ? songs
    : localRecent.map((entry) => entry.song)
  const filteredSongs = displaySongs.filter((song) =>
    matchesKeyword(
      keyword,
      song.name,
      song.al?.name,
      song.ar?.map((artist) => artist.name).join(' '),
    ),
  )

  return (
    <div className="page">
      <div className="page-header">
        <div className="min-w-0">
          <h1 className="headline-lg">
            <Trans>最近播放</Trans>
          </h1>
          <p className="page-subtitle">
            {isLogin ? (
              <Trans>最近听过的歌曲，最多显示 100 首</Trans>
            ) : (
              <Trans>保存在本地曲库的最近播放，不需要登录</Trans>
            )}
          </p>
        </div>
        <div className="page-header__actions">
          <PlayAllButton
            songs={filteredSongs}
            playlistId="recent-songs"
            source={{
              key: 'recent-songs',
              kind: 'recent',
              name: i18n._(msg`最近播放`),
              coverUrl: filteredSongs[0]?.al.picUrl,
            }}
          />
          {isLogin ? (
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              aria-label={i18n._(msg`刷新最近播放`)}
              title={i18n._(msg`刷新最近播放`)}
              className="pressable flex h-8 w-8 items-center justify-center rounded-full border border-black/8 text-ink-4 hover:border-accent/30 hover:text-accent"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          ) : null}
          {!isLogin && localRecent.length ? (
            <button
              type="button"
              onClick={() => void clearRecent()}
              aria-label={i18n._(msg`清空播放记录`)}
              title={i18n._(msg`清空播放记录`)}
              className="pressable flex h-8 w-8 items-center justify-center rounded-full border border-black/8 text-ink-4 hover:border-love/30 hover:text-love"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <SearchInput
          value={keyword}
          onChange={setKeyword}
          placeholder={i18n._(msg`搜索歌曲、歌手或专辑`)}
          wrapperClassName="w-[240px] shrink-0 max-sm:w-full"
          className="rounded-full text-[12px]"
        />
        {keyword.trim() ? (
          <span className="shrink-0 text-[11px] tabular-nums text-ink-4">
            <Trans>找到 {filteredSongs.length} 首</Trans>
          </span>
        ) : null}
      </div>

      <div className="mt-3">
        {!isLogin ? (
          displaySongs.length ? (
            <SongTable
              songs={filteredSongs}
              playlistId="recent-songs"
              source={{
                key: 'recent-songs',
                kind: 'recent',
                name: i18n._(msg`最近播放`),
                coverUrl: filteredSongs[0]?.al.picUrl,
              }}
              emptyText={i18n._(
                keyword.trim() ? msg`没有匹配的歌曲` : msg`还没有播放记录`,
              )}
              onRemoveSong={(song) => void removeRecent(song.id)}
            />
          ) : (
            <EmptyState
              icon={<History className="h-6 w-6" strokeWidth={2} />}
              title={i18n._(msg`还没有播放记录`)}
              description={i18n._(msg`播放过的歌曲会自动记录在这里。`)}
            />
          )
        ) : failed ? (
          <EmptyState
            variant="error"
            title={i18n._(msg`最近播放加载失败`)}
            description={i18n._(msg`请检查账号登录状态或本地 API 服务后重试`)}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        ) : loading && !songs.length ? (
          <div className="flex items-center justify-center gap-2 py-16 text-[12px] text-ink-4">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            <Trans>正在同步最近播放…</Trans>
          </div>
        ) : (
          <SongTable
            songs={filteredSongs}
            playlistId="recent-songs"
            source={{
              key: 'recent-songs',
              kind: 'recent',
              name: i18n._(msg`最近播放`),
              coverUrl: filteredSongs[0]?.al.picUrl,
            }}
            loading={loading}
            emptyText={i18n._(
              keyword.trim() ? msg`没有匹配的歌曲` : msg`还没有播放记录`,
            )}
          />
        )}
      </div>
    </div>
  )
}
