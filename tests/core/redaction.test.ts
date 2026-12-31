import { describe, expect, it } from 'vitest'
import {
  MAX_REDACTION_REGIONS,
  MIN_REDACTION_SIZE,
  RedactionError,
  applyRedactionsToImageData,
  createRedactionRegion,
  normalizeRedactionRegion,
  normalizeRedactionRegions,
  toPixelRect,
  type RedactionRegion,
} from '../../src/core/redaction.ts'
import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
} from '../../src/core/imageValidation.ts'
import redactionSource from '../../src/core/redaction.ts?raw'
import documentRedactionSource from '../../src/core/documentRedaction.ts?raw'
import redactionEditorSource from '../../src/ui/redactionEditor.ts?raw'
import mainSource from '../../src/main.ts?raw'

const FORBIDDEN_PATTERNS = [
  /innerHTML/,
  /outerHTML/,
  /insertAdjacentHTML/,
  /document\.write/,
  /setAttribute\s*\(\s*['"]style/,
]

function pixelAt(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): number[] {
  const index = (y * width + x) * 4
  return Array.from(data.slice(index, index + 4))
}

function expectRegionClose(
  actual: RedactionRegion | null,
  expected: RedactionRegion,
): void {
  expect(actual).not.toBeNull()
  const region = actual as RedactionRegion
  expect(region.x).toBeCloseTo(expected.x, 12)
  expect(region.y).toBeCloseTo(expected.y, 12)
  expect(region.width).toBeCloseTo(expected.width, 12)
  expect(region.height).toBeCloseTo(expected.height, 12)
}

describe('redaction region geometry', () => {
  it('membuat region dari dua titik dan menormalkan arah seret', () => {
    expectRegionClose(
      createRedactionRegion({ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.4 }),
      { x: 0.1, y: 0.1, width: 0.4, height: 0.3 },
    )
    expectRegionClose(
      createRedactionRegion({ x: 0.5, y: 0.5 }, { x: 0.2, y: 0.1 }),
      { x: 0.2, y: 0.1, width: 0.3, height: 0.4 },
    )
  })

  it('membatasi koordinat ke rentang 0..1 dan menolak region di luar gambar', () => {
    expectRegionClose(
      createRedactionRegion({ x: -0.5, y: -0.2 }, { x: 0.2, y: 0.8 }),
      { x: 0, y: 0, width: 0.2, height: 0.8 },
    )
    expect(
      createRedactionRegion({ x: 1.2, y: 1.2 }, { x: 2, y: 2 }),
    ).toBeNull()
    expect(
      createRedactionRegion({ x: Number.NaN, y: 0.1 }, { x: 0.2, y: 0.2 }),
    ).toBeNull()
  })

  it('menyaring ketukan kecil di createRedactionRegion saja', () => {
    expect(MIN_REDACTION_SIZE).toBe(0.004)
    expect(
      createRedactionRegion({ x: 0.1, y: 0.1 }, { x: 0.102, y: 0.4 }),
    ).toBeNull()
    expect(
      createRedactionRegion(
        { x: 0.1, y: 0.1 },
        { x: 0.1 + MIN_REDACTION_SIZE, y: 0.1 + MIN_REDACTION_SIZE },
      ),
    ).not.toBeNull()
  })

  it('menormalkan region kecil positif tanpa membuangnya', () => {
    expectRegionClose(
      normalizeRedactionRegion({
        x: 0.5,
        y: 0.5,
        width: 0.0001,
        height: 0.0001,
      }),
      { x: 0.5, y: 0.5, width: 0.0001, height: 0.0001 },
    )
    expect(
      normalizeRedactionRegion({ x: 0.2, y: 0.2, width: 0, height: 0.1 }),
    ).toBeNull()
    expectRegionClose(
      normalizeRedactionRegion({ x: 0.2, y: 0.2, width: -0.1, height: 0.2 }),
      { x: 0.1, y: 0.2, width: 0.1, height: 0.2 },
    )
    expect(
      normalizeRedactionRegion({
        x: 1.2,
        y: 1.2,
        width: 0.5,
        height: 0.5,
      }),
    ).toBeNull()
  })

  it('menormalkan daftar region, menyaring yang tidak valid, dan membatasi jumlah', () => {
    const regions: RedactionRegion[] = [
      { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      { x: 2, y: 2, width: 0.2, height: 0.2 },
      { x: 0.3, y: 0.3, width: 0.0001, height: 0.0001 },
    ]
    const normalized = normalizeRedactionRegions(regions)
    expect(normalized).toHaveLength(2)
    expectRegionClose(normalized[0] ?? null, {
      x: 0.1,
      y: 0.1,
      width: 0.2,
      height: 0.2,
    })
    expectRegionClose(normalized[1] ?? null, {
      x: 0.3,
      y: 0.3,
      width: 0.0001,
      height: 0.0001,
    })

    const tooMany = Array.from({ length: MAX_REDACTION_REGIONS + 1 }, () => ({
      x: 0.1,
      y: 0.1,
      width: 0.1,
      height: 0.1,
    }))
    expect(() => normalizeRedactionRegions(tooMany)).toThrow(RedactionError)
    try {
      normalizeRedactionRegions(tooMany)
    } catch (error) {
      expect(error).toMatchObject({ code: 'TOO_MANY_REGIONS' })
    }
  })

  it('mengonversi region ke rect piksel dengan floor awal dan ceil akhir', () => {
    expect(
      toPixelRect({ x: 0.1, y: 0.2, width: 0.3, height: 0.5 }, 640, 480),
    ).toEqual({ left: 64, top: 96, right: 256, bottom: 336 })
    expect(
      toPixelRect(
        { x: 0.001, y: 0.001, width: 0.001, height: 0.001 },
        1000,
        1000,
      ),
    ).toEqual({ left: 1, top: 1, right: 2, bottom: 2 })
    expect(
      toPixelRect({ x: 0, y: 0, width: 1, height: 1 }, 640, 480),
    ).toEqual({ left: 0, top: 0, right: 640, bottom: 480 })
    expect(
      toPixelRect({ x: 0, y: 0, width: 1, height: 1 }, 0, 480),
    ).toBeNull()
  })
})

describe('applyRedactionsToImageData', () => {
  it('menimpa piksel sensor solid hitam tanpa memutasi buffer sumber', () => {
    const source = new Uint8ClampedArray(4 * 4 * 4)
    for (let i = 0; i < source.length; i += 4) {
      source[i] = 10
      source[i + 1] = 20
      source[i + 2] = 30
      source[i + 3] = 40
    }
    const original = new Uint8ClampedArray(source)
    const output = applyRedactionsToImageData(
      source,
      4,
      4,
      [{ x: 0, y: 0, width: 0.5, height: 0.5 }],
    )

    expect(output).not.toBe(source)
    expect(source).toEqual(original)
    expect(pixelAt(output, 4, 0, 0)).toEqual([0, 0, 0, 255])
    expect(pixelAt(output, 4, 1, 1)).toEqual([0, 0, 0, 255])
    expect(pixelAt(output, 4, 2, 2)).toEqual([10, 20, 30, 40])
    expect(pixelAt(output, 4, 3, 3)).toEqual([10, 20, 30, 40])
  })

  it('memproses region kecil positif dan region maksimum', () => {
    const source = new Uint8ClampedArray(1000 * 1000 * 4).fill(200)
    const small = applyRedactionsToImageData(
      source,
      1000,
      1000,
      [{ x: 0.5001, y: 0.5001, width: 0.0001, height: 0.0001 }],
    )
    expect(pixelAt(small, 1000, 500, 500)).toEqual([0, 0, 0, 255])
    expect(pixelAt(small, 1000, 501, 500)).toEqual([200, 200, 200, 200])

    const full = applyRedactionsToImageData(
      new Uint8ClampedArray(2 * 2 * 4).fill(200),
      2,
      2,
      [{ x: -1, y: -1, width: 3, height: 3 }],
    )
    expect(pixelAt(full, 2, 0, 0)).toEqual([0, 0, 0, 255])
    expect(pixelAt(full, 2, 1, 1)).toEqual([0, 0, 0, 255])
  })

  it('mendukung warna solid kustom dan memvalidasi warnanya', () => {
    const source = new Uint8ClampedArray(4).fill(200)
    const output = applyRedactionsToImageData(
      source,
      1,
      1,
      [{ x: 0, y: 0, width: 1, height: 1 }],
      [12, 34, 56],
    )
    expect(pixelAt(output, 1, 0, 0)).toEqual([12, 34, 56, 255])

    expect(() =>
      applyRedactionsToImageData(
        source,
        1,
        1,
        [{ x: 0, y: 0, width: 1, height: 1 }],
        [256, 0, 0],
      ),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_COLOR' }))
  })

  it('memvalidasi dimensi, buffer, dan jumlah region', () => {
    const data = new Uint8ClampedArray(16)
    for (const [width, height] of [
      [0, 4],
      [4, 0],
      [1.5, 4],
      [MAX_IMAGE_EDGE + 1, 1],
      [8000, 4000],
    ] as const) {
      expect(() => applyRedactionsToImageData(data, width, height, [])).toThrowError(
        expect.objectContaining({ code: 'INVALID_DIMENSIONS' }),
      )
    }
    expect(MAX_IMAGE_PIXELS).toBe(25_000_000)

    expect(() =>
      applyRedactionsToImageData(
        [1, 2, 3, 4] as unknown as Uint8ClampedArray,
        1,
        1,
        [],
      ),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_BUFFER' }))

    expect(() =>
      applyRedactionsToImageData(new Uint8ClampedArray(15), 2, 2, []),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_BUFFER' }))
  })

  it('mengembalikan salinan piksel saat daftar region kosong', () => {
    const source = new Uint8ClampedArray([1, 2, 3, 255])
    const output = applyRedactionsToImageData(source, 1, 1, [])
    expect(output).toEqual(source)
    expect(output).not.toBe(source)
  })
})

describe('redactionEditor keamanan DOM', () => {
  it('tidak memakai API HTML berbahaya dan memakai SVG namespace aman', () => {
    for (const source of [
      redactionSource,
      documentRedactionSource,
      redactionEditorSource,
      mainSource,
    ]) {
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(source).not.toMatch(pattern)
      }
    }

    expect(redactionEditorSource).toContain('createElementNS')
    expect(redactionEditorSource).toContain('http://www.w3.org/2000/svg')
    expect(redactionEditorSource).toContain('viewBox')
    expect(redactionEditorSource).toContain('preserveAspectRatio')
    expect(redactionEditorSource).toContain('aspectRatio')
    expect(redactionEditorSource).toContain('hasPointerCapture')
    expect(redactionEditorSource).toContain('releasePointerCapture')
    expect(redactionEditorSource).toContain('lostpointercapture')
    expect(redactionEditorSource).toContain('Terapkan Sensor Permanen')
  })
})
