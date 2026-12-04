import { describe, expect, it } from 'vitest'
import {
  ALIGN_CLASSES,
  IMAGE_WIDTH_CLASSES,
  INDENT_CLASSES,
  parseClassTokens,
  toggleClassInList,
  toggleExclusiveClassInList,
} from './wysiwygDom'

describe('wysiwygDom class helpers', () => {
  it('parses and deduplicates whitespace-separated class tokens', () => {
    expect(parseClassTokens(null)).toEqual([])
    expect(parseClassTokens('  align-center   noindent  align-center ')).toEqual(['align-center', 'noindent'])
  })

  it('toggles mutually exclusive alignment, indent, and image width classes cleanly', () => {
    const centered = toggleExclusiveClassInList(['epigraph'], ALIGN_CLASSES, 'align-center')
    expect(centered).toEqual(['epigraph', 'align-center'])

    // Switching to right replaces center without touching unrelated classes.
    const right = toggleExclusiveClassInList(centered, ALIGN_CLASSES, 'align-right')
    expect(right).toEqual(['epigraph', 'align-right'])

    // Toggling the active class again clears the group.
    const cleared = toggleExclusiveClassInList(right, ALIGN_CLASSES, 'align-right')
    expect(cleared).toEqual(['epigraph'])

    // Indent toggle between noindent and hanging-indent.
    const noindent = toggleExclusiveClassInList(['align-justify'], INDENT_CLASSES, 'noindent')
    expect(noindent).toEqual(['align-justify', 'noindent'])
    const hanging = toggleExclusiveClassInList(noindent, INDENT_CLASSES, 'hanging-indent')
    expect(hanging).toEqual(['align-justify', 'hanging-indent'])

    // Image width toggle and explicit clear.
    const w80 = toggleExclusiveClassInList(['photo'], IMAGE_WIDTH_CLASSES, 'img-w80')
    expect(w80).toEqual(['photo', 'img-w80'])
    const orig = toggleExclusiveClassInList(w80, IMAGE_WIDTH_CLASSES, null)
    expect(orig).toEqual(['photo'])
  })

  it('toggles individual arbitrary classes without duplicates', () => {
    const added = toggleClassInList(['caption'], 'epigraph')
    expect(added).toEqual(['caption', 'epigraph'])
    const removed = toggleClassInList(added, 'caption')
    expect(removed).toEqual(['epigraph'])
  })
})
