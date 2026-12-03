import { clearApiCache } from './http'
import { usePlaylistMutationStore } from '../store/playlistMutation'
import { useUserStore } from '../store/user'

/**
 * A successful online playlist edit invalidates every cached view that can
 * contain the change, then refreshes account metadata. `clearApiCache` is
 * intentionally broad: playlist detail responses are keyed by playlist id and
 * the editor can target any of the user's playlists.
 */
export function refreshAfterPlaylistMutation(playlistId?: number | string) {
  clearApiCache()
  usePlaylistMutationStore.getState().notify(playlistId)

  const user = useUserStore.getState()
  const uid = user.profile?.userId
  if (!user.isLogin || !uid) return

  // Sidebar and playlist headers show trackCount from `/user/playlist`.
  void user.loadPlaylists(uid)
  const likedPlaylistId = user.createdPlaylists[0]?.id
  if (
    playlistId !== undefined &&
    likedPlaylistId !== undefined &&
    String(likedPlaylistId) === String(playlistId)
  ) {
    // Adding to 我喜欢的音乐 must also update the heart state.
    void user.refreshLiked(uid)
  }
}
