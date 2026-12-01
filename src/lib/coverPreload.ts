import { resizedImageUrl } from './image'

const preloaded = new Set<string>()

/**
 * Fetch and decode the cover variants used by the now-playing artwork.
 * Decoding is the important part: an image can be in the HTTP cache but still
 * paint one frame late when a component first mounts.
 */
export function preloadCover(
  src: string | null | undefined,
  sizes: ReadonlyArray<string> = ['320y320', '640y640'],
) {
  if (!src) return
  for (const size of sizes) {
    const url = resizedImageUrl(src, size)
    if (!url || preloaded.has(url)) continue
    preloaded.add(url)
    const image = new Image()
    image.decoding = 'async'
    image.src = url
    void image.decode?.().catch(() => undefined)
  }
}
