import { useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import {
  Disc3,
  Film,
  Heart,
  ListStart,
  Loader2,
  Trash2,
  UserRound,
} from 'lucide-react'
import { fetchRelatedVideos } from '../../api'
import { toast } from '../../lib/toast'
import { useLocalLibraryStore } from '../../store/localLibrary'
import { usePlayerStore } from '../../store/player'
import { useUserStore } from '../../store/user'
import { RowContextMenu, type RowMenuAction } from '../common/RowContextMenu'
import type { Song } from '../../types'

/**
 * The song row's right-click menu on top of the shared `RowContextMenu`, i.e.
 * darwin's ContextMenu — the same component the sidebar rows use. Actions are
 * the table's subset of the full song menu (the playlist picker lives in the
 * player bar and the multi-select toolbar).
 */
export function SongRowMenu({
  song,
  liked,
  onRemoveFromPlaylist,
  children,
}: {
  song: Song
  liked: boolean
  onRemoveFromPlaylist?: () => void | Promise<void>
  children: ReactNode
}) {
  const { i18n } = useLingui()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)

  const queueAsNext = async () => {
    if (busy) return
    setBusy(true)
    try {
      const queued = await usePlayerStore.getState().playNext(song)
      if (queued) toast.success(i18n._(msg`已设为下一首播放`))
      else toast.info(i18n._(msg`这首歌正在播放`))
    } finally {
      setBusy(false)
    }
  }

  const toggleLike = async () => {
    const user = useUserStore.getState()
    if (!user.isLogin) {
      await useLocalLibraryStore.getState().toggleFavorite(song)
      return
    }
    await user.likeSong(song.id, !liked)
  }

  const openRelatedVideos = async () => {
    if (busy) return
    setBusy(true)
    try {
      const videos = await fetchRelatedVideos(song, 8)
      const first = videos[0]
      if (!first) {
        toast.info(i18n._(msg`未找到相关视频`))
        return
      }
      if (first.kind === 'mv') {
        void navigate({ to: '/mv/$id', params: { id: String(first.id) } })
      } else {
        void navigate({
          to: '/video/$id',
          params: { id: String(first.id) },
          search: {
            kind: first.kind,
            title: first.title,
            cover: first.cover ?? '',
            artist: first.artist ?? '',
            duration: first.duration ?? 0,
          },
        })
      }
    } catch {
      toast.error(i18n._(msg`相关视频加载失败`))
    } finally {
      setBusy(false)
    }
  }

  const removeFromPlaylist = async () => {
    if (!onRemoveFromPlaylist || busy) return
    setBusy(true)
    try {
      await onRemoveFromPlaylist()
      toast.success(i18n._(msg`已从歌单移除`))
    } catch {
      toast.error(i18n._(msg`移除失败`))
    } finally {
      setBusy(false)
    }
  }

  const artists = (song.ar ?? []).filter((artist) => artist.id)
  const icon = (node: ReactNode) => (
    <span className="shrink-0 text-ink-3">{node}</span>
  )

  const items: RowMenuAction[] = [
    {
      key: 'next',
      label: <Trans>下一首播放</Trans>,
      icon: icon(<ListStart className="h-4 w-4" />),
      disabled: busy,
      onSelect: () => void queueAsNext(),
    },
    {
      key: 'like',
      label: liked ? <Trans>取消喜欢</Trans> : <Trans>喜欢</Trans>,
      icon: (
        <span className={liked ? 'shrink-0 text-love' : 'shrink-0 text-ink-3'}>
          <Heart className={liked ? 'h-4 w-4 fill-current' : 'h-4 w-4'} />
        </span>
      ),
      onSelect: () => void toggleLike(),
    },
    ...artists.map((artist, index) => ({
      key: `artist-${artist.id}`,
      label: <Trans>查看歌手：{artist.name}</Trans>,
      icon: icon(<UserRound className="h-4 w-4" />),
      separatorBefore: index === 0,
      onSelect: () =>
        void navigate({
          to: '/artist/$id',
          params: { id: String(artist.id) },
        }),
    })),
    ...(song.al.id
      ? [
          {
            key: 'album',
            label: <Trans>查看专辑：{song.al.name}</Trans>,
            icon: icon(<Disc3 className="h-4 w-4" />),
            onSelect: () =>
              void navigate({
                to: '/albums/$id',
                params: { id: String(song.al.id) },
              }),
          },
        ]
      : []),
    {
      key: 'videos',
      label: <Trans>相关视频</Trans>,
      icon: icon(
        busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Film className="h-4 w-4" />,
      ),
      disabled: busy,
      onSelect: () => void openRelatedVideos(),
    },
    ...(onRemoveFromPlaylist
      ? [
          {
            key: 'remove',
            label: <Trans>从歌单移除</Trans>,
            icon: icon(<Trash2 className="h-4 w-4" />),
            destructive: true,
            separatorBefore: true,
            disabled: busy,
            onSelect: () => void removeFromPlaylist(),
          },
        ]
      : []),
  ]

  return (
    <RowContextMenu items={items} asChild={false}>
      {children}
    </RowContextMenu>
  )
}
