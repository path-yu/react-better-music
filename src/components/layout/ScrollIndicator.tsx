import { useEffect, useRef, type RefObject } from 'react'

/**
 * macOS-style overlay scroll indicator for the main content scroller.
 *
 * `.apple-content` hides its native scrollbar: Chromium keeps the native bar
 * strip outside the scrollport, so full-bleed glass bars (the sticky 最新 MV /
 * 最新音乐 headers, filter bars) could not paint the rightmost ~10px of the
 * column. This thumb is drawn over the content in `.main-column` instead, so
 * bars reach the column edge and the scroll position stays visible.
 *
 * Visibility mirrors the shell's `is-scrolling` class, which already ignores
 * programmatic scroll restores, so page transitions never flash the thumb.
 */
export function ScrollIndicator({
  targetRef,
}: {
  targetRef: RefObject<HTMLElement | null>
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    startY: number
    startScroll: number
    travel: number
    maxScroll: number
  } | null>(null)

  useEffect(() => {
    const target = targetRef.current
    const track = trackRef.current
    const thumb = thumbRef.current
    if (!target || !track || !thumb) return

    const update = () => {
      const trackHeight = track.clientHeight
      const maxScroll = target.scrollHeight - target.clientHeight
      if (trackHeight <= 0 || maxScroll < 1) {
        thumb.style.opacity = '0'
        return
      }
      // Clear the "nothing to scroll" override so the visible class applies.
      thumb.style.opacity = ''
      const thumbHeight = Math.max(
        36,
        Math.min(
          trackHeight,
          (target.clientHeight / target.scrollHeight) * trackHeight,
        ),
      )
      const travel = Math.max(0, trackHeight - thumbHeight)
      const top =
        (Math.min(Math.max(target.scrollTop, 0), maxScroll) / maxScroll) * travel
      thumb.style.height = `${thumbHeight}px`
      thumb.style.transform = `translateY(${top}px)`
    }

    const show = () => {
      update()
      thumb.dataset.visible = 'true'
    }

    const hide = () => {
      if (dragRef.current) return
      delete thumb.dataset.visible
    }

    const sync = () => {
      if (target.classList.contains('is-scrolling')) show()
      else hide()
    }

    const observer = new MutationObserver(sync)
    observer.observe(target, {
      attributes: true,
      attributeFilter: ['class'],
    })

    const onScroll = () => {
      if (target.classList.contains('is-scrolling') || dragRef.current) {
        update()
      }
    }
    target.addEventListener('scroll', onScroll, { passive: true })

    const resize = new ResizeObserver(() => {
      if (thumb.dataset.visible) update()
    })
    resize.observe(target)
    resize.observe(track)

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      const maxScroll = target.scrollHeight - target.clientHeight
      const trackHeight = track.clientHeight
      const thumbHeight = thumb.getBoundingClientRect().height
      const travel = trackHeight - thumbHeight
      if (maxScroll < 1 || travel <= 0) return
      event.preventDefault()
      thumb.setPointerCapture(event.pointerId)
      dragRef.current = {
        startY: event.clientY,
        startScroll: target.scrollTop,
        travel,
        maxScroll,
      }
      target.classList.add('is-scrolling')
      show()
    }

    const onPointerMove = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const delta = ((event.clientY - drag.startY) / drag.travel) * drag.maxScroll
      target.scrollTop = drag.startScroll + delta
      update()
    }

    const endDrag = (event: PointerEvent) => {
      if (!dragRef.current) return
      dragRef.current = null
      try {
        thumb.releasePointerCapture(event.pointerId)
      } catch {
        // capture may already be gone
      }
      update()
      if (!target.classList.contains('is-scrolling')) hide()
    }

    thumb.addEventListener('pointerdown', onPointerDown)
    thumb.addEventListener('pointermove', onPointerMove)
    thumb.addEventListener('pointerup', endDrag)
    thumb.addEventListener('pointercancel', endDrag)

    sync()
    return () => {
      observer.disconnect()
      target.removeEventListener('scroll', onScroll)
      resize.disconnect()
      thumb.removeEventListener('pointerdown', onPointerDown)
      thumb.removeEventListener('pointermove', onPointerMove)
      thumb.removeEventListener('pointerup', endDrag)
      thumb.removeEventListener('pointercancel', endDrag)
    }
  }, [targetRef])

  return (
    <div
      ref={trackRef}
      aria-hidden="true"
      className="pointer-events-none absolute right-[3px] top-1 z-[25] w-[7px]"
      // Stops above the floating player bar (its height is published by the
      // shell as `--player-height`) so the thumb never slides behind the glass.
      style={{ bottom: 'calc(var(--player-height, 0px) + 4px)' }}
    >
      <div
        ref={thumbRef}
        className="pointer-events-none absolute left-0 top-0 w-full rounded-full bg-black/[0.26] opacity-0 transition-opacity duration-200 hover:bg-black/40 data-[visible=true]:pointer-events-auto data-[visible=true]:opacity-100 dark:bg-white/[0.28] dark:hover:bg-white/45"
        style={{ height: 36 }}
      />
    </div>
  )
}
