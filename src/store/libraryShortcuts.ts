import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type LibraryShortcutKind = 'local-playlist' | 'playlist' | 'album'

export interface LibraryShortcut {
  /** Stable identity: `${kind}:${targetId}`. */
  id: string
  kind: LibraryShortcutKind
  targetId: string
  name: string
  coverUrl?: string
}

interface LibraryShortcutState {
  shortcuts: LibraryShortcut[]
  addShortcut: (shortcut: LibraryShortcut) => void
  removeShortcut: (id: string) => void
  toggleShortcut: (shortcut: LibraryShortcut) => void
}

export const useLibraryShortcutStore = create<LibraryShortcutState>()(
  persist(
    (set) => ({
      shortcuts: [],
      addShortcut: (shortcut) =>
        set((state) =>
          state.shortcuts.some((item) => item.id === shortcut.id)
            ? state
            : { shortcuts: [...state.shortcuts, shortcut] },
        ),
      removeShortcut: (id) =>
        set((state) => ({
          shortcuts: state.shortcuts.filter((item) => item.id !== id),
        })),
      toggleShortcut: (shortcut) =>
        set((state) => {
          const exists = state.shortcuts.some((item) => item.id === shortcut.id)
          return {
            shortcuts: exists
              ? state.shortcuts.filter((item) => item.id !== shortcut.id)
              : [...state.shortcuts, shortcut],
          }
        }),
    }),
    {
      name: 'react-music-library-shortcuts',
      version: 1,
      partialize: (state) => ({ shortcuts: state.shortcuts }),
    },
  ),
)
