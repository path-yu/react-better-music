import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { QueueSourceKind } from '../types'

/** Short source labels shown above the playback queue. */
export const QUEUE_SOURCE_LABELS: Record<QueueSourceKind, MessageDescriptor> = {
  playlist: msg`网络歌单`,
  'local-playlist': msg`本地歌单`,
  album: msg`专辑`,
  artist: msg`歌手`,
  toplist: msg`排行榜`,
  daily: msg`每日推荐`,
  search: msg`搜索`,
  recent: msg`最近播放`,
  favorites: msg`我喜欢的音乐`,
  latest: msg`最新音乐`,
  cache: msg`本地缓存`,
  single: msg`单曲`,
  user: msg`用户`,
  other: msg`播放列表`,
}
