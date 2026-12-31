import { describe, expect, it } from 'vitest'
import {
  MAX_SESSION_PAGES,
  MAX_SESSION_TOTAL_BYTES,
  canAddPageToSession,
  createDocumentSession,
  getSessionTotalBytes,
  isPageLocked,
  isPageRedacted,
  isPageWatermarked,
  movePageInSession,
  normalizeRedactionBox,
  removePageFromSession,
  type ScannedPage,
} from '../../src/core/session.ts'

function makePage(
  id: string,
  bytes = 16,
  overrides: Partial<ScannedPage> = {},
): ScannedPage {
  return {
    id,
    sourceType: 'image',
    originalMeta: { name: `${id}.png` },
    blob: new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
    width: 10,
    height: 10,
    rotation: 0,
    filter: 'original',
    redactions: [],
    ...overrides,
  }
}

describe('normalizeRedactionBox', () => {
  it('mengunci keempat tepi ke rentang 0..1', () => {
    expect(normalizeRedactionBox({ x: -0.2, y: 0.1, w: 0.5, h: 1.5 })).toEqual({
      x: 0,
      y: 0.1,
      w: 0.3,
      h: 0.9,
    })
  })

  it('menghasilkan lebar dan tinggi 0 untuk w/h negatif', () => {
    expect(normalizeRedactionBox({ x: 0.25, y: 0.5, w: -0.3, h: -0.2 })).toEqual({
      x: 0.25,
      y: 0.5,
      w: 0,
      h: 0,
    })
  })

  it('memotong kotak yang melewati tepi kanan dan bawah', () => {
    const box = normalizeRedactionBox({ x: 0.8, y: 0.7, w: 0.5, h: 0.5 })
    expect(box.x).toBe(0.8)
    expect(box.y).toBe(0.7)
    expect(box.w).toBeCloseTo(0.2, 10)
    expect(box.h).toBeCloseTo(0.3, 10)
  })
})

describe('createDocumentSession', () => {
  it('membuat sesi kosong dengan id stabil', () => {
    const session = createDocumentSession('sesi-1', 1_700_000_000_000)
    expect(session.id).toBe('sesi-1')
    expect(session.pages).toEqual([])
    expect(session.exportPreset).toBe('original')
    expect(session.lastFilter).toBe('original')
    expect(session.createdAt).toBe(1_700_000_000_000)
  })
})

describe('status kunci halaman', () => {
  it('membedakan halaman redaksi, watermark, dan terkunci', () => {
    const clean = makePage('halaman-1')
    const redacted = makePage('halaman-2', 16, {
      redactions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
    })
    const watermarked = makePage('halaman-3', 16, {
      watermarkApplied: true,
    })

    expect(isPageRedacted(clean)).toBe(false)
    expect(isPageWatermarked(clean)).toBe(false)
    expect(isPageLocked(clean)).toBe(false)

    expect(isPageRedacted(redacted)).toBe(true)
    expect(isPageWatermarked(redacted)).toBe(false)
    expect(isPageLocked(redacted)).toBe(true)

    expect(isPageRedacted(watermarked)).toBe(false)
    expect(isPageWatermarked(watermarked)).toBe(true)
    expect(isPageLocked(watermarked)).toBe(true)
  })
})

describe('koleksi halaman sesi', () => {
  it('menghitung total byte dan membatasi jumlah serta ukuran sesi', () => {
    const session = createDocumentSession('sesi-1')
    session.pages.push(makePage('halaman-1', 10))
    expect(getSessionTotalBytes(session)).toBe(10)
    expect(canAddPageToSession(session, 10)).toBe(true)
    expect(canAddPageToSession(session, MAX_SESSION_TOTAL_BYTES)).toBe(false)

    const full = createDocumentSession('sesi-2')
    for (let index = 0; index < MAX_SESSION_PAGES; index += 1) {
      full.pages.push(makePage(`halaman-${index + 1}`))
    }
    expect(canAddPageToSession(full, 1)).toBe(false)
    expect(MAX_SESSION_TOTAL_BYTES).toBe(80 * 1024 * 1024)
  })

  it('memindahkan halaman hanya ke arah yang valid', () => {
    const session = createDocumentSession('sesi-1')
    session.pages.push(makePage('a'), makePage('b'), makePage('c'))

    expect(movePageInSession(session, 'c', 'up')).toBe(true)
    expect(session.pages.map((page) => page.id)).toEqual(['a', 'c', 'b'])
    expect(movePageInSession(session, 'c', 'up')).toBe(true)
    expect(session.pages.map((page) => page.id)).toEqual(['c', 'a', 'b'])
    expect(movePageInSession(session, 'c', 'up')).toBe(false)
    expect(movePageInSession(session, 'b', 'down')).toBe(false)
    expect(movePageInSession(session, 'tidak-ada', 'down')).toBe(false)
  })

  it('menghapus halaman berdasarkan id tanpa mengubah halaman lain', () => {
    const session = createDocumentSession('sesi-1')
    const first = makePage('a', 16, { watermarkApplied: true })
    const second = makePage('b')
    session.pages.push(first, second)

    const removed = removePageFromSession(session, 'a')
    expect(removed).toBe(first)
    expect(session.pages.map((page) => page.id)).toEqual(['b'])
    expect(isPageLocked(second)).toBe(false)
    expect(removePageFromSession(session, 'a')).toBeNull()
  })
})
