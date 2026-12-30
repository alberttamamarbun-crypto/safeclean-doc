import { describe, expect, it } from 'vitest'
import {
  DOCUMENT_FILTERS,
  applyFilterToImageData,
  type DocumentFilter,
} from '../../src/core/imageFilters.ts'
import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
} from '../../src/core/imageValidation.ts'

function makeImage(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4
      const [red, green, blue, alpha] = pixel(x, y)
      data[index] = red
      data[index + 1] = green
      data[index + 2] = blue
      data[index + 3] = alpha
    }
  }
  return data
}

function alphaAt(data: Uint8ClampedArray, pixel: number): number {
  return data[pixel * 4 + 3]
}

describe('validasi data gambar', () => {
  const valid = new Uint8ClampedArray(2 * 2 * 4)

  it('menolak dimensi nol, negatif, dan bukan bilangan bulat', () => {
    expect(() =>
      applyFilterToImageData(valid, 0, 2, 'original'),
    ).toThrow(RangeError)
    expect(() =>
      applyFilterToImageData(valid, 2, -1, 'original'),
    ).toThrow(RangeError)
    expect(() =>
      applyFilterToImageData(valid, 2.5, 2, 'original'),
    ).toThrow(RangeError)
    expect(() =>
      applyFilterToImageData(valid, Number.NaN, 2, 'original'),
    ).toThrow(RangeError)
  })

  it('menolak dimensi melebihi batas edge dan total piksel', () => {
    expect(() =>
      applyFilterToImageData(valid, MAX_IMAGE_EDGE + 1, 1, 'original'),
    ).toThrow(RangeError)
    expect(() =>
      applyFilterToImageData(
        valid,
        MAX_IMAGE_EDGE,
        Math.floor(MAX_IMAGE_PIXELS / MAX_IMAGE_EDGE) + 1,
        'original',
      ),
    ).toThrow(RangeError)
  })

  it('menolak panjang buffer yang tidak sesuai dimensi', () => {
    expect(() =>
      applyFilterToImageData(new Uint8ClampedArray(15), 2, 2, 'original'),
    ).toThrow(RangeError)
    expect(() =>
      applyFilterToImageData(new Uint8ClampedArray(0), 4, 4, 'grayscale'),
    ).toThrow(RangeError)
  })

  it('menolak nama filter yang tidak dikenal', () => {
    expect(() =>
      applyFilterToImageData(
        valid,
        2,
        2,
        'tidak-ada' as DocumentFilter,
      ),
    ).toThrow(RangeError)
  })
})

describe('filter piksel dokumen', () => {
  it('menyediakan empat filter dengan urutan yang tetap', () => {
    expect(DOCUMENT_FILTERS).toEqual([
      'original',
      'color-enhance',
      'grayscale',
      'bw',
    ])
  })

  it('original menyalin data persis tanpa memodifikasi input', () => {
    const src = makeImage(2, 2, (x, y) => [
      x * 100 + 10,
      y * 80 + 20,
      50,
      100 + x + y,
    ])
    const snapshot = Array.from(src)
    const out = applyFilterToImageData(src, 2, 2, 'original')

    expect(out).not.toBe(src)
    expect(Array.from(out)).toEqual(snapshot)
    expect(Array.from(src)).toEqual(snapshot)
  })

  it('semua filter menghasilkan buffer baru yang valid tanpa mutasi input', () => {
    const width = 4
    const height = 3
    const src = makeImage(width, height, (x, y) => [
      30 + x * 50,
      40 + y * 60,
      70 + x * 15,
      80 + ((x + y * width) % 100),
    ])
    const snapshot = Array.from(src)

    for (const filter of DOCUMENT_FILTERS) {
      const out = applyFilterToImageData(src, width, height, filter)
      expect(out).not.toBe(src)
      expect(out).toBeInstanceOf(Uint8ClampedArray)
      expect(out.length).toBe(src.length)
      expect(Array.from(src)).toEqual(snapshot)

      for (let pixel = 0; pixel < width * height; pixel += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          const value = out[pixel * 4 + channel]
          expect(value).toBeGreaterThanOrEqual(0)
          expect(value).toBeLessThanOrEqual(255)
        }
        expect(alphaAt(out, pixel)).toBe(alphaAt(src, pixel))
      }
    }
  })

  it('color-enhance mengubah warna secara halus dan menjaga alpha', () => {
    const src = makeImage(3, 1, (x) => [
      [80, 130, 200][x],
      [110, 120, 160][x],
      [140, 150, 90][x],
      211,
    ])
    const out = applyFilterToImageData(src, 3, 1, 'color-enhance')

    expect(Array.from(out)).not.toEqual(Array.from(src))
    for (let pixel = 0; pixel < 3; pixel += 1) {
      expect(alphaAt(out, pixel)).toBe(211)
      for (let channel = 0; channel < 3; channel += 1) {
        const delta = Math.abs(
          out[pixel * 4 + channel] - src[pixel * 4 + channel],
        )
        expect(delta).toBeGreaterThan(0)
        expect(delta).toBeLessThanOrEqual(60)
      }
    }
  })

  it('grayscale menghasilkan kanal R, G, B identik dan meregangkan kontras aman', () => {
    const src = makeImage(2, 1, (x) => {
      const level = x === 0 ? 100 : 200
      return [level, level, level, 155]
    })
    const out = applyFilterToImageData(src, 2, 1, 'grayscale')

    for (let pixel = 0; pixel < 2; pixel += 1) {
      expect(out[pixel * 4]).toBe(out[pixel * 4 + 1])
      expect(out[pixel * 4 + 1]).toBe(out[pixel * 4 + 2])
      expect(alphaAt(out, pixel)).toBe(155)
    }
    expect(out[0]).toBe(0)
    expect(out[4]).toBe(255)
  })

  it('grayscale menggunakan bobot luminance dan tidak membagi nol pada warna seragam', () => {
    const src = makeImage(1, 1, () => [255, 0, 0, 90])
    const out = applyFilterToImageData(src, 1, 1, 'grayscale')

    expect(out[0]).toBe(76)
    expect(out[1]).toBe(76)
    expect(out[2]).toBe(76)
    expect(out[3]).toBe(90)

    const uniform = makeImage(2, 2, () => [140, 140, 140, 77])
    const uniformOut = applyFilterToImageData(uniform, 2, 2, 'grayscale')
    expect(Array.from(uniformOut)).toEqual(Array.from(uniform))
  })

  it('bw hanya menghasilkan 0 atau 255 dan tetap membaca teks di area berbayang', () => {
    const width = 96
    const height = 64
    const src = makeImage(width, height, (x, y) => {
      const inTextColumn =
        (x >= 20 && x < 24) || (x >= 28 && x < 32) || (x >= 64 && x < 68)
      const inTextRow = y >= 18 && y < 46
      if (inTextColumn && inTextRow) {
        return [22, 22, 22, 180]
      }
      const background = Math.round(130 + (x / (width - 1)) * 100)
      return [background, background, background, 210]
    })

    const out = applyFilterToImageData(src, width, height, 'bw')
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      const value = out[pixel * 4]
      expect(value === 0 || value === 255).toBe(true)
      expect(out[pixel * 4 + 1]).toBe(value)
      expect(out[pixel * 4 + 2]).toBe(value)
      expect(alphaAt(out, pixel)).toBe(alphaAt(src, pixel))
    }

    const valueAt = (x: number, y: number): number => out[(y * width + x) * 4]
    expect(valueAt(21, 32)).toBe(0)
    expect(valueAt(29, 32)).toBe(0)
    expect(valueAt(65, 32)).toBe(0)
    expect(valueAt(8, 32)).toBe(255)
    expect(valueAt(88, 32)).toBe(255)
  })
})
