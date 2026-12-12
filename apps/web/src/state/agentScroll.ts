/**
 * Pure sticky-bottom scroll state transitions for the Agent chat stream.
 *
 * Keeps auto-following while the user stays pinned to the bottom, detaches immediately on
 * any upward wheel tick or upward scroll away from the bottom (even during rapid streaming
 * deltas), and re-engages only when the user scrolls back down to the bottom edge.
 */

export const BOTTOM_REENGAGE_PX = 24
export const UPWARD_DETACH_MIN_DISTANCE_PX = 2

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export function getDistanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight)
}

export function nextStickyOnWheel(args: {
  stickToBottom: boolean
  deltaY: number
  scrollHeight: number
  clientHeight: number
}): boolean {
  if (args.deltaY < 0 && args.scrollHeight > args.clientHeight + 1) {
    return false
  }
  return args.stickToBottom
}

export function nextStickyOnScroll(args: {
  stickToBottom: boolean
  lastScrollTop: number
  metrics: ScrollMetrics
}): { stickToBottom: boolean; lastScrollTop: number } {
  const { scrollTop, scrollHeight, clientHeight } = args.metrics
  const distanceFromBottom = getDistanceFromBottom(args.metrics)

  if (scrollTop < args.lastScrollTop && distanceFromBottom > UPWARD_DETACH_MIN_DISTANCE_PX) {
    return { stickToBottom: false, lastScrollTop: scrollTop }
  }

  if (scrollHeight <= clientHeight + 1) {
    return { stickToBottom: true, lastScrollTop: scrollTop }
  }

  if (!args.stickToBottom) {
    if (scrollTop >= args.lastScrollTop && distanceFromBottom <= BOTTOM_REENGAGE_PX) {
      return { stickToBottom: true, lastScrollTop: scrollTop }
    }
    return { stickToBottom: false, lastScrollTop: scrollTop }
  }

  return { stickToBottom: true, lastScrollTop: scrollTop }
}

export function shouldAutoScrollToBottom(args: {
  stickToBottom: boolean
  lastScrollTop: number
  metrics: ScrollMetrics
}): { shouldScroll: boolean; stickToBottom: boolean; lastScrollTop: number } {
  if (!args.stickToBottom) {
    return {
      shouldScroll: false,
      stickToBottom: false,
      lastScrollTop: args.metrics.scrollTop,
    }
  }

  const distanceFromBottom = getDistanceFromBottom(args.metrics)
  if (
    args.metrics.scrollTop < args.lastScrollTop &&
    distanceFromBottom > UPWARD_DETACH_MIN_DISTANCE_PX
  ) {
    return {
      shouldScroll: false,
      stickToBottom: false,
      lastScrollTop: args.metrics.scrollTop,
    }
  }

  return {
    shouldScroll: true,
    stickToBottom: true,
    lastScrollTop: args.metrics.scrollTop,
  }
}
