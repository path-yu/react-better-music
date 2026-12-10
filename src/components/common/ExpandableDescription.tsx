import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { cn } from '../../lib/format'

interface ExpandableDescriptionProps {
  text: string
  /**
   * Collapsed height in px; the default is exactly four 12px lines (19.5px
   * line height), so the last visible line is never cut in half.
   */
  previewHeight?: number
  className?: string
  textClassName?: string
}

/**
 * Shared expand/collapse block for artist bios, playlist descriptions and
 * album notes. Uses the measured content height (like the artist page) instead
 * of a fixed line clamp, so the transition is smooth at any width.
 */
export function ExpandableDescription({
  text,
  previewHeight = 78,
  className,
  textClassName,
}: ExpandableDescriptionProps) {
  // NetEase notes often carry runs of blank lines (an album blurb, three
  // empty lines, the title). Keep at most one, so the preview shows text.
  const content = text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u3000]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const [expanded, setExpanded] = useState(false)
  const [height, setHeight] = useState(0)
  const [expandedMaxHeight, setExpandedMaxHeight] = useState(520)
  const textRef = useRef<HTMLParagraphElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const updateMaxHeight = () => {
      setExpandedMaxHeight(
        Math.min(520, Math.max(260, window.innerHeight * 0.6)),
      )
    }
    updateMaxHeight()
    window.addEventListener('resize', updateMaxHeight)
    return () => window.removeEventListener('resize', updateMaxHeight)
  }, [])

  useEffect(() => {
    setExpanded(false)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [text])

  useEffect(() => {
    if (!expanded && scrollRef.current) scrollRef.current.scrollTop = 0
  }, [expanded])

  useLayoutEffect(() => {
    const element = textRef.current
    if (!element) return
    const measure = () => setHeight(element.scrollHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])

  const canExpand = height > previewHeight
  const needsExpandedScroll =
    expanded && canExpand && height > expandedMaxHeight
  const visibleHeight = !height
    ? undefined
    : canExpand && !expanded
      ? previewHeight
      : Math.min(height, expandedMaxHeight)

  return (
    <div className={className}>
      <div
        ref={scrollRef}
        className={cn(
          // Do not animate `height` here. Each frame forces the browser to
          // relayout and re-rasterise every text line, which made glyph edges
          // shimmer during expand/collapse. The state change now happens in a
          // single layout pass; only the chevron animates.
          expanded
            ? 'overflow-y-auto overscroll-contain'
            : 'overflow-hidden',
        )}
        style={{ height: visibleHeight }}
      >
        {needsExpandedScroll ? (
          <div className="sticky top-0 z-10 flex justify-end pb-1">
            <button
              type="button"
              onClick={() => setExpanded(false)}
              // Arbitrary colour values on purpose: the shared dark remaps
              // `.dark [class~="bg-white/90"]` and `[class~="hover:bg-white"]`
              // are more specific than Tailwind's `dark:` utilities, so they
              // used to invert this chip back to white with dark text on hover.
              className="inline-flex items-center gap-1 rounded-full border border-black/8 bg-[rgba(255,255,255,0.9)] px-2.5 py-1 text-[11px] text-accent shadow-sm backdrop-blur-md transition-colors hover:bg-[#ffffff] dark:border-white/10 dark:bg-[rgba(28,28,30,0.92)] dark:hover:bg-[rgba(40,40,42,0.9)]"
            >
              <Trans>收起</Trans>
              <ChevronUp className="h-3 w-3" />
            </button>
          </div>
        ) : null}
        <p
          ref={textRef}
          className={cn(
            'whitespace-pre-wrap text-left text-[12px] leading-relaxed text-ink-3',
            textClassName,
          )}
        >
          {content}
        </p>
      </div>
      {canExpand ? (
        <div className="mt-1.5 flex justify-start">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="inline-flex items-center gap-1 text-[11px] text-accent transition-colors hover:text-accent-hover"
          >
            {expanded ? <Trans>收起</Trans> : <Trans>展开全部</Trans>}
            <ChevronDown
              className={cn(
                'h-3 w-3 transition-transform duration-300 motion-reduce:transition-none',
                expanded && 'rotate-180',
              )}
            />
          </button>
        </div>
      ) : null}
    </div>
  )
}
