import { describe, expect, it } from 'vitest'
import {
  BOTTOM_REENGAGE_PX,
  nextStickyOnScroll,
  nextStickyOnWheel,
  shouldAutoScrollToBottom,
} from './agentScroll'

describe('agentScroll', () => {
  it('detaches immediately on upward wheel when container overflows', () => {
    expect(
      nextStickyOnWheel({
        stickToBottom: true,
        deltaY: -10,
        scrollHeight: 1200,
        clientHeight: 500,
      }),
    ).toBe(false)
  })

  it('stays sticky on downward wheel or when container does not overflow', () => {
    expect(
      nextStickyOnWheel({
        stickToBottom: true,
        deltaY: 40,
        scrollHeight: 1200,
        clientHeight: 500,
      }),
    ).toBe(true)

    expect(
      nextStickyOnWheel({
        stickToBottom: true,
        deltaY: -40,
        scrollHeight: 500,
        clientHeight: 500,
      }),
    ).toBe(true)
  })

  it('detaches on small upward scroll even within re-engage threshold (trackpad / drag)', () => {
    const next = nextStickyOnScroll({
      stickToBottom: true,
      lastScrollTop: 500,
      metrics: { scrollTop: 492, scrollHeight: 1000, clientHeight: 500 },
    })
    expect(next).toEqual({ stickToBottom: false, lastScrollTop: 492 })
  })

  it('stays pinned when content shrinks while anchored at bottom', () => {
    const next = nextStickyOnScroll({
      stickToBottom: true,
      lastScrollTop: 700,
      metrics: { scrollTop: 300, scrollHeight: 800, clientHeight: 500 },
    })
    expect(next).toEqual({ stickToBottom: true, lastScrollTop: 300 })
  })

  it('does not falsely detach when content grows before pending scroll event fires', () => {
    const next = nextStickyOnScroll({
      stickToBottom: true,
      lastScrollTop: 500,
      metrics: { scrollTop: 500, scrollHeight: 1250, clientHeight: 500 },
    })
    expect(next).toEqual({ stickToBottom: true, lastScrollTop: 500 })
  })

  it('remains detached while scrolled up and re-engages only after scrolling back to bottom', () => {
    const mid = nextStickyOnScroll({
      stickToBottom: false,
      lastScrollTop: 200,
      metrics: { scrollTop: 320, scrollHeight: 1000, clientHeight: 500 },
    })
    expect(mid).toEqual({ stickToBottom: false, lastScrollTop: 320 })

    const nearBottom = nextStickyOnScroll({
      stickToBottom: false,
      lastScrollTop: 320,
      metrics: {
        scrollTop: 500 - BOTTOM_REENGAGE_PX,
        scrollHeight: 1000,
        clientHeight: 500,
      },
    })
    expect(nearBottom).toEqual({
      stickToBottom: true,
      lastScrollTop: 500 - BOTTOM_REENGAGE_PX,
    })
  })

  it('aborts auto-scroll if user already scrolled up before async scroll event arrived', () => {
    const decision = shouldAutoScrollToBottom({
      stickToBottom: true,
      lastScrollTop: 500,
      metrics: { scrollTop: 420, scrollHeight: 1080, clientHeight: 500 },
    })
    expect(decision).toEqual({
      shouldScroll: false,
      stickToBottom: false,
      lastScrollTop: 420,
    })
  })

  it('allows auto-scroll while pinned and blocks it while unpinned', () => {
    expect(
      shouldAutoScrollToBottom({
        stickToBottom: true,
        lastScrollTop: 500,
        metrics: { scrollTop: 500, scrollHeight: 1080, clientHeight: 500 },
      }),
    ).toEqual({
      shouldScroll: true,
      stickToBottom: true,
      lastScrollTop: 500,
    })

    expect(
      shouldAutoScrollToBottom({
        stickToBottom: false,
        lastScrollTop: 200,
        metrics: { scrollTop: 200, scrollHeight: 1080, clientHeight: 500 },
      }),
    ).toEqual({
      shouldScroll: false,
      stickToBottom: false,
      lastScrollTop: 200,
    })
  })
})
