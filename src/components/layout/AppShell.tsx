import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { PlayerBar } from '../player/PlayerBar'
import { NowPlaying } from '../player/NowPlaying'
import { useUiStore } from '../../store/ui'
import { useSidebarCollapsed } from '../../lib/useSidebarLayout'
import { useUserStore } from '../../store/user'
import { usePlayerStore } from '../../store/player'
import { useSettingsStore } from '../../store/settings'
import { useLocalLibraryStore } from '../../store/localLibrary'
import { isDesktopShell } from '../../lib/desktop'
import { useDesktopCommands } from '../../lib/desktopCommands'
import { reportDesktopLog } from '../../lib/desktopBridge'
import { useRemoteBridge } from '../../lib/remoteBridge'
import { useDesktopLyricsPublisher } from '../../lib/desktopLyrics'
import { applyTheme } from '../../lib/theme'
import { getLastLoginRefreshAt, getLoginCookie, refreshLogin } from '../../lib/session'
import { installNetworkStatus } from '../../lib/networkStatus'
import { RoutePending } from './RoutePending'
import { ScrollIndicator } from './ScrollIndicator'

// The queue panel and login dialog are only needed after a user action; keep
// them out of the first-paint parse. NowPlaying stays eager because it owns
// the player effects and is cheap to mount (it renders null while closed).
const QueuePanel = lazy(() =>
  import('../player/QueuePanel').then((module) => ({ default: module.QueuePanel })),
)
const LoginModal = lazy(() =>
  import('./LoginModal').then((module) => ({ default: module.LoginModal })),
)
const ImportPlaylistDialog = lazy(() =>
  import('../playlists/ImportPlaylistDialog').then((module) => ({
    default: module.ImportPlaylistDialog,
  })),
)
const YtDlpDialog = lazy(() =>
  import('./YtDlpDialog').then((module) => ({ default: module.YtDlpDialog })),
)

/** Rotate the login cookie every few hours so the persisted session never dies. */
const LOGIN_REFRESH_INTERVAL = 6 * 60 * 60 * 1000
/** Keys that take over scrolling from a still-pending restoration. */
const SCROLL_INTERRUPT_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
])
/** Give up a restore whose page never grows tall enough for the saved offset. */
const SCROLL_RESTORE_TIMEOUT_MS = 6000
/** Scroll events caused by our own writes arrive within a frame or two. */
const PROGRAMMATIC_SCROLL_GRACE_MS = 250

type RouteDirection = 'enter' | 'forward' | 'back' | 'replace'
type SlideDirection = 'forward' | 'back'

function historyIndexOf(location: { state?: unknown } | undefined) {
  const state = location?.state as { __TSR_index?: number } | null | undefined
  return typeof state?.__TSR_index === 'number' ? state.__TSR_index : 0
}

/**
 * Copy live form values and inner scroll offsets into a detached route clone.
 * Runs after the clone is attached so scrollTop can be clamped against real
 * layout.
 */
function syncSnapshotInterior(source: HTMLElement, clone: HTMLElement) {
  const sourceNodes = source.querySelectorAll('*')
  const cloneNodes = clone.querySelectorAll('*')
  if (sourceNodes.length !== cloneNodes.length) return
  sourceNodes.forEach((sourceNode, index) => {
    if (!(sourceNode instanceof HTMLElement)) return
    const cloneNode = cloneNodes[index]
    if (!(cloneNode instanceof HTMLElement)) return
    if (sourceNode.scrollTop || sourceNode.scrollLeft) {
      cloneNode.scrollTop = sourceNode.scrollTop
      cloneNode.scrollLeft = sourceNode.scrollLeft
    }
    if (
      sourceNode instanceof HTMLInputElement &&
      cloneNode instanceof HTMLInputElement
    ) {
      cloneNode.checked = sourceNode.checked
      if (sourceNode.type !== 'file') cloneNode.value = sourceNode.value
    } else if (
      sourceNode instanceof HTMLTextAreaElement &&
      cloneNode instanceof HTMLTextAreaElement
    ) {
      cloneNode.value = sourceNode.value
    } else if (
      sourceNode instanceof HTMLSelectElement &&
      cloneNode instanceof HTMLSelectElement
    ) {
      cloneNode.value = sourceNode.value
    }
  })
}

/**
 * Freeze the outgoing route into a viewport-sized layer for the iOS push
 * transition. The layer is kept detached from React's tree (hosts are empty
 * siblings) and animates under/over the incoming route depending on direction.
 */
function captureSlideSnapshot(
  main: HTMLElement,
  host: HTMLElement,
  direction: SlideDirection,
) {
  const oldRoute = main.querySelector<HTMLElement>(':scope > .route-fade')
  if (!oldRoute) return null
  // Video frames are not cloned; those routes fall back to the enter-only slide.
  if (oldRoute.querySelector('video')) return null

  const layer = document.createElement('div')
  layer.className = 'route-snapshot-layer'
  layer.setAttribute('aria-hidden', 'true')
  layer.dataset.routeSlide = direction
  layer.style.height = `${main.clientHeight}px`

  const clone = oldRoute.cloneNode(true) as HTMLElement
  clone.classList.remove('route-fade')
  clone.removeAttribute('data-route-transition')
  clone.removeAttribute('data-route-direction')
  clone.style.animation = 'none'
  clone.style.margin = '0'

  const mainRect = main.getBoundingClientRect()
  const oldRect = oldRoute.getBoundingClientRect()
  clone.style.position = 'absolute'
  clone.style.left = `${oldRect.left - mainRect.left}px`
  clone.style.top = `${oldRect.top - mainRect.top}px`
  clone.style.width = `${oldRect.width}px`

  layer.appendChild(clone)
  host.appendChild(layer)
  syncSnapshotInterior(oldRoute, clone)
  return layer
}

export function AppShell({ children }: { children: ReactNode }) {
  const { i18n } = useLingui()
  const router = useRouter()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  // History entries carry TanStack's running index; comparing consecutive
  // values gives push/back direction for the iOS-style slide transition.
  const historyIndex = useRouterState({
    select: (state) =>
      (state.location.state as { __TSR_index?: number } | undefined)
        ?.__TSR_index ?? 0,
  })
  // Playback/user detail pages are destinations, not list positions. They must
  // start at the top and must not write a scroll entry that would be restored
  // when the same page is opened again.
  const resetScrollOnEnter =
    pathname.startsWith('/mv/') ||
    pathname.startsWith('/video/') ||
    pathname.startsWith('/users/')
  const contentRef = useRef<HTMLElement>(null)
  // Shell root: publishes the reserved scrollbar gutter as a CSS variable so
  // full-bleed bars can reach the visible edges of the main column.
  const shellRef = useRef<HTMLDivElement>(null)
  // Empty positioned siblings that hold the frozen outgoing page layer, so
  // React never reconciles our imperative snapshot DOM.
  const snapshotBelowRef = useRef<HTMLDivElement>(null)
  const snapshotAboveRef = useRef<HTMLDivElement>(null)
  const routeSnapshotRef = useRef<HTMLDivElement | null>(null)
  const routeSnapshotTimerRef = useRef<number | undefined>(undefined)
  // True while a saved scroll offset is being restored: scroll events from
  // the restore must not overwrite the saved offset with a clamped value.
  const restoringRef = useRef(false)
  // Layout-effect resets run before the previous route's passive save effect
  // has detached, so our own scroll events are ignored for a short window.
  const programmaticScrollUntilRef = useRef(0)
  // Held while the entering page is still too short for its saved offset.
  const [restorePending, setRestorePending] = useState(false)
  // Direction is frozen for the lifetime of the route wrapper so re-renders
  // during a page's load cannot restart or flip its enter animation.
  const routeMotionRef = useRef<{
    pathname: string
    index: number
    direction: RouteDirection
  }>({ pathname, index: historyIndex, direction: 'enter' })
  if (routeMotionRef.current.pathname !== pathname) {
    const previousIndex = routeMotionRef.current.index
    routeMotionRef.current = {
      pathname,
      index: historyIndex,
      direction:
        historyIndex > previousIndex
          ? 'forward'
          : historyIndex < previousIndex
            ? 'back'
            : 'replace',
    }
  }
  const routeDirection = routeMotionRef.current.direction
  const loginOpen = useUiStore((state) => state.loginOpen)
  const importPlaylistOpen = useUiStore((state) => state.importPlaylistOpen)
  const closeImportPlaylist = useUiStore((state) => state.closeImportPlaylist)
  const ytDlpDialogOpen = useUiStore((state) => state.ytDlpDialogOpen)
  const closeYtDlpDialog = useUiStore((state) => state.closeYtDlpDialog)
  const closeLogin = useUiStore((state) => state.closeLogin)
  const sidebarOpen = useUiStore((state) => state.sidebarOpen)
  const sidebarCollapsed = useSidebarCollapsed()
  const closeSidebar = useUiStore((state) => state.closeSidebar)
  const theme = useUiStore((state) => state.theme)
  const palette = useUiStore((state) => state.palette)
  const initSession = useUserStore((state) => state.initSession)
  const hasQueue = usePlayerStore((state) => state.queue.length > 0)
  const showQueue = usePlayerStore((state) => state.showQueue)
  const ensureLyrics = usePlayerStore((state) => state.ensureLyrics)
  const loadLocalLibrary = useLocalLibraryStore((state) => state.load)
  const disableDevTools = useSettingsStore((state) => state.disableDevTools)
  const routeTransition = useSettingsStore((state) => state.routeTransition)

  useDesktopLyricsPublisher()
  useDesktopCommands()
  useRemoteBridge()

  // iOS push: freeze the outgoing page before the router unmounts it, then
  // animate it out alongside the incoming page. Runs only for the slide mode.
  useEffect(() => {
    const unsubscribe = router.subscribe('onBeforeNavigate', (event) => {
      if (routeSnapshotTimerRef.current !== undefined) {
        window.clearTimeout(routeSnapshotTimerRef.current)
        routeSnapshotTimerRef.current = undefined
      }
      routeSnapshotRef.current?.remove()
      routeSnapshotRef.current = null

      if (!event.pathChanged) return
      if (useSettingsStore.getState().routeTransition !== 'slide') return
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

      const fromIndex = historyIndexOf(event.fromLocation)
      const toIndex = historyIndexOf(event.toLocation)
      const direction: SlideDirection | null =
        toIndex > fromIndex ? 'forward' : toIndex < fromIndex ? 'back' : null
      if (!direction) return

      const main = contentRef.current
      const host =
        direction === 'forward'
          ? snapshotBelowRef.current
          : snapshotAboveRef.current
      if (!main || !host) return

      const layer = captureSlideSnapshot(main, host, direction)
      if (!layer) return
      routeSnapshotRef.current = layer
      // A cancelled navigation never reaches its commit layout effect; drop
      // the unused snapshot instead of leaving a frozen layer on screen.
      routeSnapshotTimerRef.current = window.setTimeout(() => {
        layer.remove()
        if (routeSnapshotRef.current === layer) routeSnapshotRef.current = null
        routeSnapshotTimerRef.current = undefined
      }, 1000)
    })
    return () => {
      unsubscribe()
      if (routeSnapshotTimerRef.current !== undefined) {
        window.clearTimeout(routeSnapshotTimerRef.current)
        routeSnapshotTimerRef.current = undefined
      }
      routeSnapshotRef.current?.remove()
      routeSnapshotRef.current = null
    }
  }, [router])

  // Diagnostics only: no heartbeat/reload watchdog here. A renderer reload
  // interrupts audio, so page lifetime is logged for investigation instead.
  useEffect(() => {
    if (!isDesktopShell()) return
    const onPageHide = () => reportDesktopLog('renderer-pagehide')
    const onBeforeUnload = () => reportDesktopLog('renderer-beforeunload')
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  useEffect(() => {
    applyTheme(theme, palette)
  }, [theme, palette])

  useEffect(() => {
    closeSidebar()
  }, [pathname, closeSidebar])

  // The mobile drawer is a floating layer, so Escape must dismiss it and hand
  // focus back to the menu button that opened it.
  useEffect(() => {
    if (!sidebarOpen) return
    const trigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSidebar()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      trigger?.focus()
    }
  }, [sidebarOpen, closeSidebar])

  useEffect(() => installNetworkStatus(), [])

  useEffect(() => {
    void initSession()
  }, [initSession])

  // Guest library is read once per launch; mutations keep the store in sync.
  useEffect(() => {
    void loadLocalLibrary()
  }, [loadLocalLibrary])

  // The persisted queue only keeps ids/metadata, so after a refresh the current
  // track has no lyric text until something calls loadAt (i.e. pressing play).
  // Fetch it up front so the immersive view is already populated.
  useEffect(() => {
    void ensureLyrics()
  }, [ensureLyrics])

  // Warm the lazy queue/login chunks after the first paint so opening them does
  // not pay a module download.
  useEffect(() => {
    const preload = () => {
      void import('../player/QueuePanel')
      void import('./LoginModal')
    }

    // Safari (web build) has no requestIdleCallback; calling it would throw
    // and take the whole shell down.
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(preload, { timeout: 2500 })
      return () => window.cancelIdleCallback(id)
    }
    const timer = window.setTimeout(preload, 1500)
    return () => window.clearTimeout(timer)
  }, [])

  // Desktop lockdown. The main process disables WebView2 DevTools for the next
  // launch (see src/bun/index.ts); this blocks the in-page shortcuts and the
  // context menu immediately for the current session.
  useEffect(() => {
    if (!isDesktopShell() || !disableDevTools) return
    const onContextMenu = (event: MouseEvent) => event.preventDefault()
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      const blocked =
        event.key === 'F12' ||
        (event.ctrlKey && event.shiftKey && ['i', 'j', 'c'].includes(key)) ||
        (event.metaKey && event.altKey && ['i', 'j', 'c'].includes(key)) ||
        (event.ctrlKey && key === 'u')
      if (!blocked) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('contextmenu', onContextMenu, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('contextmenu', onContextMenu, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [disableDevTools])

  useEffect(() => {
    const keepAlive = () => {
      if (!getLoginCookie()) return
      if (Date.now() - getLastLoginRefreshAt() < LOGIN_REFRESH_INTERVAL) return
      void refreshLogin()
    }
    const timer = window.setInterval(keepAlive, 30 * 60 * 1000)
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') keepAlive()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('focus', keepAlive)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('focus', keepAlive)
    }
  }, [])

  useEffect(() => {
    // 滚动条仅在滚动时显示：标记当前正在滚动的容器，停止滚动后自动移除。
    let hideTimer: number | undefined
    let activeElement: HTMLElement | null = null

    const clearActive = () => {
      activeElement?.classList.remove('is-scrolling')
      activeElement = null
    }

    const handleScroll = (event: Event) => {
      // A programmatic restore/reset must not flash the scrollbar: to the
      // user the page simply appears in place.
      if (
        restoringRef.current ||
        performance.now() < programmaticScrollUntilRef.current
      ) {
        return
      }
      const element =
        event.target instanceof HTMLElement ? event.target : document.documentElement
      if (activeElement !== element) {
        activeElement?.classList.remove('is-scrolling')
        activeElement = element
      }
      element.classList.add('is-scrolling')
      if (hideTimer) window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(() => {
        hideTimer = undefined
        clearActive()
      }, 700)
    }

    document.addEventListener('scroll', handleScroll, true)
    return () => {
      document.removeEventListener('scroll', handleScroll, true)
      if (hideTimer) window.clearTimeout(hideTimer)
      clearActive()
    }
  }, [])

  // Reset / restore before the browser paints the entering route, so the
  // first frame the user sees is already at the target offset.
  useLayoutEffect(() => {
    const element = contentRef.current
    if (!element) return
    const key = `scroll:${pathname}`

    const writeScroll = (top: number) => {
      programmaticScrollUntilRef.current =
        performance.now() + PROGRAMMATIC_SCROLL_GRACE_MS
      element.classList.remove('is-scrolling')
      element.scrollTop = top
    }

    const settle = () => {
      restoringRef.current = false
      element.removeAttribute('data-scroll-restoring')
      setRestorePending(false)
    }

    if (resetScrollOnEnter) {
      sessionStorage.removeItem(key)
      writeScroll(0)
      settle()
      return
    }

    const saved = Number(sessionStorage.getItem(key) ?? 0)
    if (!saved || saved <= 0) {
      writeScroll(0)
      settle()
      return
    }

    // Fast path: the page (or its route cache) already renders tall enough.
    // Writing here lands before paint; no skeleton or scroll is ever shown.
    writeScroll(saved)
    if (Math.abs(element.scrollTop - saved) <= 1) {
      settle()
      return
    }

    // The entering page is still shorter than the saved offset (skeleton,
    // async data). Keep it hidden behind a skeleton and wait until it can
    // hold the offset, then reveal already positioned.
    writeScroll(0)
    restoringRef.current = true
    element.dataset.scrollRestoring = 'true'
    setRestorePending(true)

    let stopped = false
    let raf = 0
    const guard: { id?: number } = {}

    const onWheel = () => finish()
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_INTERRUPT_KEYS.has(event.key)) finish()
    }
    const removeListeners = () => {
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('touchstart', onWheel)
      window.removeEventListener('keydown', onKeyDown)
      if (guard.id !== undefined) window.clearTimeout(guard.id)
    }

    const finish = (top?: number) => {
      if (stopped) return
      stopped = true
      if (raf) cancelAnimationFrame(raf)
      removeListeners()
      restoringRef.current = false
      if (top !== undefined) writeScroll(top)
      element.removeAttribute('data-scroll-restoring')
      setRestorePending(false)
    }

    // Real input means the user has taken over: reveal immediately at the
    // current position instead of keeping the page hidden.
    element.addEventListener('wheel', onWheel, { passive: true })
    element.addEventListener('touchstart', onWheel, { passive: true })
    window.addEventListener('keydown', onKeyDown)
    guard.id = window.setTimeout(() => finish(), SCROLL_RESTORE_TIMEOUT_MS)

    const maxScroll = () =>
      Math.max(0, element.scrollHeight - element.clientHeight)

    const tick = () => {
      if (stopped) return
      if (maxScroll() >= saved - 1) {
        writeScroll(saved)
        if (Math.abs(element.scrollTop - saved) <= 1) {
          finish()
          return
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)

    return () => {
      // The next route decides its own visibility; do not update state from
      // a cleanup that may also run on unmount.
      stopped = true
      if (raf) cancelAnimationFrame(raf)
      removeListeners()
      restoringRef.current = false
      element.removeAttribute('data-scroll-restoring')
    }
  }, [pathname, resetScrollOnEnter])

  // The main column normally has no native scrollbar (overlay thumb in
  // ScrollIndicator), so this gutter is 0; a platform that forces a real
  // scrollbar still gets its strip compensated for full-bleed bars via
  // `--scrollbar-gutter`.
  useLayoutEffect(() => {
    const shell = shellRef.current
    const element = contentRef.current
    if (!shell || !element) return

    const apply = () => {
      const gutter = Math.max(
        0,
        Math.round((element.offsetWidth - element.clientWidth) / 2),
      )
      shell.style.setProperty('--scrollbar-gutter', `${gutter}px`)
    }

    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // The glass player bar floats over the bottom of the scroll area. Publish
  // its measured height as `--player-height` so the scroll container reserves
  // exactly enough bottom padding and the last row is never cut by the glass.
  useLayoutEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const bar = shell.querySelector<HTMLElement>('.main-column > .player-glass')
    if (!bar) {
      shell.style.removeProperty('--player-height')
      return
    }

    const apply = () => {
      const height = Math.round(bar.getBoundingClientRect().height)
      if (height > 0) shell.style.setProperty('--player-height', `${height}px`)
    }

    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(bar)
    return () => {
      observer.disconnect()
      shell.style.removeProperty('--player-height')
    }
  }, [hasQueue])

  // Start the frozen outgoing page's exit on the same paint the new route's
  // enter animation begins. The layer direction was decided at navigation
  // start; data-route-motion triggers the CSS animation.
  useLayoutEffect(() => {
    const layer = routeSnapshotRef.current
    if (!layer) return
    routeSnapshotRef.current = null
    if (routeSnapshotTimerRef.current !== undefined) {
      window.clearTimeout(routeSnapshotTimerRef.current)
      routeSnapshotTimerRef.current = undefined
    }

    layer.dataset.routeMotion =
      layer.dataset.routeSlide === 'back' ? 'back' : 'forward'

    const removeLayer = () => {
      layer.remove()
      if (routeSnapshotTimerRef.current !== undefined) {
        window.clearTimeout(routeSnapshotTimerRef.current)
        routeSnapshotTimerRef.current = undefined
      }
    }
    layer.addEventListener('animationend', removeLayer, { once: true })
    routeSnapshotTimerRef.current = window.setTimeout(removeLayer, 700)
  }, [pathname])

  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    // Do not persist a playback page's scroll; the layout effect above always
    // resets to the top when it is entered.
    if (resetScrollOnEnter) return
    const key = `scroll:${pathname}`
    // Scroll fires every frame; sessionStorage writes are synchronous. Keep
    // the latest offset in memory and persist it at most every 150ms.
    let latest: number | null = null
    let timer: number | undefined
    const flush = () => {
      timer = undefined
      if (latest === null) return
      try {
        sessionStorage.setItem(key, String(latest))
      } catch {
        // storage may be unavailable
      }
      latest = null
    }
    const handleScroll = () => {
      if (
        restoringRef.current ||
        performance.now() < programmaticScrollUntilRef.current
      ) {
        return
      }
      latest = element.scrollTop
      if (timer === undefined) timer = window.setTimeout(flush, 150)
    }
    element.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      element.removeEventListener('scroll', handleScroll)
      if (timer !== undefined) window.clearTimeout(timer)
      // Persist the last offset seen on this route before leaving it.
      flush()
    }
  }, [pathname, resetScrollOnEnter])

  return (
    <div ref={shellRef} className="app-shell ">
      <div className="app-window">
        <TopBar />
        <div
          className={[
            'app-body',
            sidebarOpen ? 'nav-open' : '',
            sidebarCollapsed ? 'sidebar-collapsed' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <Sidebar />
          <div className="main-column relative overflow-hidden">
            <div
              ref={snapshotBelowRef}
              className="route-snapshot-host"
              aria-hidden="true"
            />
            <main ref={contentRef} className="apple-content relative">
              {/* Route modules are code-split: while the next page's chunk is
                  in flight the old view is already gone, so without a fallback
                  the content area is blank for 150–300ms (the white flash on a
                  first visit). Suspense keeps the skeleton in place instead. */}
              <Suspense fallback={<RoutePending />}>
                {/* Keyed by route so each navigation fades in from scratch. */}
                <div
                  key={pathname}
                  className="route-fade"
                  data-route-transition={routeTransition}
                  data-route-direction={routeDirection}
                >
                  {children}
                </div>
              </Suspense>
              {restorePending ? (
                <div className="route-restore-pending" aria-hidden="true">
                  <RoutePending />
                </div>
              ) : null}
            </main>
            <ScrollIndicator targetRef={contentRef} />
            {hasQueue && <PlayerBar />}
            <div
              ref={snapshotAboveRef}
              className="route-snapshot-host"
              aria-hidden="true"
            />
          </div>
        </div>
        {sidebarOpen ? (
          <button
            type="button"
            aria-label={i18n._(msg`关闭导航`)}
            className="sidebar-backdrop"
            onClick={closeSidebar}
          />
        ) : null}
        <NowPlaying />
        {showQueue ? (
          <Suspense fallback={null}>
            <QueuePanel />
          </Suspense>
        ) : null}
        {loginOpen ? (
          <Suspense fallback={null}>
            <LoginModal open onOpenChange={(open) => !open && closeLogin()} />
          </Suspense>
        ) : null}
        {importPlaylistOpen ? (
          <Suspense fallback={null}>
            <ImportPlaylistDialog
              open
              onOpenChange={(open) => !open && closeImportPlaylist()}
            />
          </Suspense>
        ) : null}
        {ytDlpDialogOpen ? (
          <Suspense fallback={null}>
            <YtDlpDialog
              open
              onOpenChange={(open) => !open && closeYtDlpDialog()}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  )
}
