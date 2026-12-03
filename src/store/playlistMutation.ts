import { create } from 'zustand'

interface PlaylistMutationState {
  /** Increments after a successful add/remove so open playlist pages refetch. */
  version: number
  playlistId?: number | string
  notify: (playlistId?: number | string) => void
}

export const usePlaylistMutationStore = create<PlaylistMutationState>()(
  (set) => ({
    version: 0,
    playlistId: undefined,
    notify: (playlistId) =>
      set((state) => ({ version: state.version + 1, playlistId })),
  }),
)
