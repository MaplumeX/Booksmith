import type { EpubArchive, EpubPackage } from '@booksmith/core'
import { describe, expect, it } from 'vitest'
import { compareFileNames, groupFiles } from './bookStore'

function makeBook(paths: string[], spineIds: string[] = []): { pkg: EpubPackage; archive: EpubArchive } {
  const manifest = paths.map((path, index) => {
    const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    const mediaType =
      ext === 'xhtml'
        ? 'application/xhtml+xml'
        : ext === 'css'
          ? 'text/css'
          : ext === 'jpg' || ext === 'png'
            ? `image/${ext === 'jpg' ? 'jpeg' : ext}`
            : 'application/octet-stream'
    return {
      id: `item-${index + 1}`,
      href: path,
      path,
      mediaType,
      properties: [],
    }
  })

  const pkg: EpubPackage = {
    version: '3.0',
    uniqueIdentifierId: 'uid',
    opfPath: 'OEBPS/content.opf',
    metadata: {
      title: 'Test',
      language: 'zh',
      identifier: 'urn:uuid:test',
      creators: [],
      publisher: '',
      date: '',
      description: '',
      subjects: [],
      rights: '',
    },
    manifest,
    spine: spineIds,
  }

  const archive: EpubArchive = {
    order: paths,
    entries: new Map(paths.map((p) => [p, new Uint8Array()])),
  }

  return { pkg, archive }
}

describe('compareFileNames', () => {
  it('sorts numbered filenames in natural numeric order', () => {
    const input = ['1.jpg', '10.jpg', '100.jpg', '101.jpg', '2.jpg', '3.jpg', '20.jpg']
    expect([...input].sort(compareFileNames)).toEqual([
      '1.jpg',
      '2.jpg',
      '3.jpg',
      '10.jpg',
      '20.jpg',
      '100.jpg',
      '101.jpg',
    ])
  })

  it('sorts prefixed and multi-segment numbered filenames naturally', () => {
    const input = ['OEBPS/Images/img10.png', 'OEBPS/Images/img2.png', 'OEBPS/Images/img1.png', 'OEBPS/Images/img100.png']
    expect([...input].sort(compareFileNames)).toEqual([
      'OEBPS/Images/img1.png',
      'OEBPS/Images/img2.png',
      'OEBPS/Images/img10.png',
      'OEBPS/Images/img100.png',
    ])

    const dotted = ['1.10.jpg', '1.2.jpg', '1.1.jpg', '2.1.jpg']
    expect([...dotted].sort(compareFileNames)).toEqual(['1.1.jpg', '1.2.jpg', '1.10.jpg', '2.1.jpg'])
  })

  it('breaks ties deterministically for leading zeros and duplicate basenames across directories', () => {
    const zeros = ['2.jpg', '02.jpg', '1.jpg', '01.jpg', '001.jpg']
    expect([...zeros].sort(compareFileNames)).toEqual(['001.jpg', '01.jpg', '1.jpg', '02.jpg', '2.jpg'])

    const sameBase = ['OEBPS/dir10/1.jpg', 'OEBPS/dir2/1.jpg', 'OEBPS/dir1/1.jpg']
    expect([...sameBase].sort(compareFileNames)).toEqual([
      'OEBPS/dir1/1.jpg',
      'OEBPS/dir2/1.jpg',
      'OEBPS/dir10/1.jpg',
    ])
  })
})

describe('groupFiles', () => {
  it('sorts image, style, and non-spine text files naturally while preserving spine order for chapters', () => {
    const paths = [
      'OEBPS/Text/ch10.xhtml',
      'OEBPS/Text/ch2.xhtml',
      'OEBPS/Text/ch1.xhtml',
      'OEBPS/Text/appendix10.xhtml',
      'OEBPS/Text/appendix2.xhtml',
      'OEBPS/Styles/s10.css',
      'OEBPS/Styles/s2.css',
      'OEBPS/Styles/s1.css',
      'OEBPS/Images/1.jpg',
      'OEBPS/Images/10.jpg',
      'OEBPS/Images/100.jpg',
      'OEBPS/Images/101.jpg',
      'OEBPS/Images/2.jpg',
    ]
    // Spine explicitly puts ch10 before ch1 before ch2; appendix2 and appendix10 are not in spine.
    const { pkg, archive } = makeBook(paths, ['item-1', 'item-3', 'item-2'])
    const groups = groupFiles(pkg, archive)

    expect(groups.find((g) => g.group === 'Text')?.paths).toEqual([
      'OEBPS/Text/ch10.xhtml',
      'OEBPS/Text/ch1.xhtml',
      'OEBPS/Text/ch2.xhtml',
      'OEBPS/Text/appendix2.xhtml',
      'OEBPS/Text/appendix10.xhtml',
    ])
    expect(groups.find((g) => g.group === 'Styles')?.paths).toEqual([
      'OEBPS/Styles/s1.css',
      'OEBPS/Styles/s2.css',
      'OEBPS/Styles/s10.css',
    ])
    expect(groups.find((g) => g.group === 'Images')?.paths).toEqual([
      'OEBPS/Images/1.jpg',
      'OEBPS/Images/2.jpg',
      'OEBPS/Images/10.jpg',
      'OEBPS/Images/100.jpg',
      'OEBPS/Images/101.jpg',
    ])
  })
})
