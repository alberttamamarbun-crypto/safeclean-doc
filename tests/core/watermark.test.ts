import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WATERMARK_CONFIG,
  MAX_WATERMARK_TEXT_LENGTH,
  MAX_WATERMARK_TILES,
  WATERMARK_LIMITS,
  WatermarkError,
  computeWatermarkPlacements,
  normalizeWatermarkConfig,
  sanitizeWatermarkText,
  validateWatermarkConfig,
} from '../../src/core/watermark.ts'
import {
  MAX_IMAGE_EDGE,
} from '../../src/core/imageValidation.ts'
import watermarkSource from '../../src/core/watermark.ts?raw'
import documentWatermarkSource from '../../src/core/documentWatermark.ts?raw'
import watermarkPanelSource from '../../src/ui/watermarkPanel.ts?raw'
import mainSource from '../../src/main.ts?raw'

const FORBIDDEN_PATTERNS = [
  /innerHTML/,
  /outerHTML/,
  /insertAdjacentHTML/,
  /document\.write/,
  /setAttribute\s*\(\s*['"]style/,
]

describe('watermark config', () => {
  it('memakai default gelap dan pola tiled tanpa watermark merek aplikasi', () => {
    expect(DEFAULT_WATERMARK_CONFIG.color).toBe('dark')
    expect(DEFAULT_WATERMARK_CONFIG.layout).toBe('tiled')
    expect(DEFAULT_WATERMARK_CONFIG.angleDeg).toBe(-30)
    expect(DEFAULT_WATERMARK_CONFIG.opacity).toBeCloseTo(0.18, 12)
    expect(DEFAULT_WATERMARK_CONFIG.scale).toBe(1)
    expect(DEFAULT_WATERMARK_CONFIG.text).not.toMatch(/safeclean|privasi/i)
  })

  it('menghapus kontrol, penanda BiDi, dan merapikan whitespace', () => {
    expect(
      sanitizeWatermarkText(
        'A\u200EB\u200FC\u061CD\u202AE\u202BF\u2066G\u2069\n\tH\u0000\u007F',
      ),
    ).toBe('ABCDEFG H')
    expect(sanitizeWatermarkText('  HANYA   UNTUK\nVERIFIKASI  ')).toBe(
      'HANYA UNTUK VERIFIKASI',
    )
  })

  it('membatasi panjang teks dan mempertahankan payload XSS sebagai teks literal', () => {
    const long = 'X'.repeat(MAX_WATERMARK_TEXT_LENGTH + 20)
    expect(sanitizeWatermarkText(long)).toHaveLength(
      MAX_WATERMARK_TEXT_LENGTH,
    )

    const payload = '<script>alert(1)</script> <img src=x onerror=alert(2)>'
    expect(sanitizeWatermarkText(payload)).toBe(payload)
  })

  it('menolak teks kosong saat validasi wajib dan mengembalikan salinan baru', () => {
    expect(() => validateWatermarkConfig({ text: '   ' })).toThrow(
      WatermarkError,
    )
    try {
      validateWatermarkConfig({ text: '\u200E\u200F\u061C' })
    } catch (error) {
      expect(error).toMatchObject({ code: 'EMPTY_TEXT' })
    }

    const config = validateWatermarkConfig(
      { text: '  UJI  ', color: 'light', layout: 'center' },
      { requireText: true },
    )
    expect(config).toMatchObject({
      text: 'UJI',
      color: 'light',
      layout: 'center',
    })
    expect(config).not.toBe(DEFAULT_WATERMARK_CONFIG)
  })

  it('melakukan clamp angka, fallback NaN/Infinity, dan whitelist layout/warna', () => {
    const clamped = normalizeWatermarkConfig({
      text: 'UJI',
      opacity: 99,
      angleDeg: -999,
      scale: 999,
      layout: 'unknown',
      color: 'neon',
    })
    expect(clamped.opacity).toBe(WATERMARK_LIMITS.opacity.max)
    expect(clamped.angleDeg).toBe(WATERMARK_LIMITS.angleDeg.min)
    expect(clamped.scale).toBe(WATERMARK_LIMITS.scale.max)
    expect(clamped.layout).toBe('tiled')
    expect(clamped.color).toBe('dark')

    const fallback = normalizeWatermarkConfig({
      text: 'UJI',
      opacity: Number.NaN,
      angleDeg: Number.POSITIVE_INFINITY,
      scale: Number.NEGATIVE_INFINITY,
    })
    expect(fallback.opacity).toBe(DEFAULT_WATERMARK_CONFIG.opacity)
    expect(fallback.angleDeg).toBe(DEFAULT_WATERMARK_CONFIG.angleDeg)
    expect(fallback.scale).toBe(DEFAULT_WATERMARK_CONFIG.scale)
  })
})

describe('watermark placements', () => {
  it('membuat satu placement tengah dengan maxWidth proporsional', () => {
    const placements = computeWatermarkPlacements(640, 480, {
      text: 'HANYA UNTUK VERIFIKASI',
      layout: 'center',
      angleDeg: -20,
      opacity: 0.2,
      scale: 1,
      color: 'dark',
    })

    expect(placements).toHaveLength(1)
    const placement = placements[0]
    expect(placement).toBeDefined()
    if (!placement) return
    expect(placement.x).toBe(320)
    expect(placement.y).toBe(240)
    expect(placement.rotationDeg).toBe(-20)
    expect(placement.maxWidth).toBeCloseTo(480 * 0.85, 8)
    expect(placement.maxWidth).toBeLessThanOrEqual(640)
    expect(placement.fontSize).toBeGreaterThan(0)
  })

  it('menutup seluruh area secara merata dengan total tiled <= 64 tanpa memotong bagian bawah', () => {
    const width = 1000
    const height = 2000
    const placements = computeWatermarkPlacements(width, height, {
      ...DEFAULT_WATERMARK_CONFIG,
      text: 'HANYA UNTUK VERIFIKASI',
    })

    expect(placements.length).toBeGreaterThan(8)
    expect(placements.length).toBeLessThanOrEqual(MAX_WATERMARK_TILES)

    const xs = placements.map((placement) => placement.x)
    const ys = placements.map((placement) => placement.y)
    expect(Math.min(...xs)).toBeLessThan(width * 0.15)
    expect(Math.max(...xs)).toBeGreaterThan(width * 0.85)
    expect(Math.min(...ys)).toBeLessThan(height * 0.1)
    expect(Math.max(...ys)).toBeGreaterThan(height * 0.9)
    expect(Math.max(...ys)).toBeLessThan(height)

    for (const placement of placements) {
      expect(placement.x).toBeGreaterThan(0)
      expect(placement.x).toBeLessThan(width)
      expect(placement.y).toBeGreaterThan(0)
      expect(placement.y).toBeLessThan(height)
      expect(placement.maxWidth).toBeGreaterThan(0)
      expect(placement.maxWidth).toBeLessThanOrEqual(width)
    }

    const uniqueXs = new Set(xs.map((value) => value.toFixed(3)))
    const uniqueYs = new Set(ys.map((value) => value.toFixed(3)))
    expect(uniqueXs.size * uniqueYs.size).toBe(placements.length)
  })

  it('menskalakan maxWidth dan posisi secara proporsional terhadap dimensi gambar', () => {
    const small = computeWatermarkPlacements(500, 1000, DEFAULT_WATERMARK_CONFIG)
    const large = computeWatermarkPlacements(1000, 2000, DEFAULT_WATERMARK_CONFIG)
    expect(large.length).toBe(small.length)
    expect(large[0]?.maxWidth).toBeCloseTo((small[0]?.maxWidth ?? 0) * 2, 6)
    expect(large[0]?.fontSize).toBeCloseTo((small[0]?.fontSize ?? 0) * 2, 6)
  })

  it('menolak dimensi tidak valid atau terlalu besar', () => {
    for (const [width, height] of [
      [0, 100],
      [100, 0],
      [Number.NaN, 100],
      [MAX_IMAGE_EDGE + 1, 100],
      [8000, 4000],
    ] as const) {
      expect(() =>
        computeWatermarkPlacements(width, height, DEFAULT_WATERMARK_CONFIG),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_DIMENSIONS' }))
    }
  })
})

describe('watermark keamanan DOM dan integrasi', () => {
  it('tidak memakai API HTML berbahaya dan panel memakai DOM aman', () => {
    for (const source of [
      watermarkSource,
      documentWatermarkSource,
      watermarkPanelSource,
      mainSource,
    ]) {
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(source).not.toMatch(pattern)
      }
    }

    expect(watermarkPanelSource).toContain('Tanpa Watermark')
    expect(watermarkPanelSource).toContain('Pakai Watermark')
    expect(watermarkPanelSource).toContain('aria-pressed')
    expect(watermarkPanelSource).toContain('requestAnimationFrame')
    expect(watermarkPanelSource).toContain('!destroyed')
    expect(documentWatermarkSource).not.toContain('stripImageMetadata')
    expect(documentWatermarkSource).toContain('renderWatermarkLayer')
  })
})
