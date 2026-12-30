import { describe, expect, it } from 'vitest'
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  detectImageType,
  parseImageDimensions,
  validateImageBlob,
} from '../../src/core/imageValidation.ts'

function concatBytes(...parts: Array<number[] | Uint8Array>): Uint8Array {
  const arrays = parts.map((part) =>
    part instanceof Uint8Array ? part : Uint8Array.from(part),
  )
  const total = arrays.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of arrays) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function imageBlob(bytes: Uint8Array, type: string): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return new Blob([buffer], { type })
}

function u16be(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff]
}

function u16le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

function u32be(value: number): number[] {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]
}

function u32le(value: number): number[] {
  return [
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ]
}

function u24le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff]
}

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set(u32be(13), 8)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  bytes.set(u32be(width), 16)
  bytes.set(u32be(height), 20)
  return bytes
}

function jpegSegment(marker: number, payload: number[]): Uint8Array {
  const length = payload.length + 2
  return Uint8Array.from([
    0xff,
    marker,
    (length >>> 8) & 0xff,
    length & 0xff,
    ...payload,
  ])
}

function sof0Segment(width: number, height: number): Uint8Array {
  return jpegSegment(0xc0, [
    0x08,
    ...u16be(height),
    ...u16be(width),
    0x03,
    0x01,
    0x11,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ])
}

function fakeSofInApp1Payload(fakeWidth: number, fakeHeight: number): number[] {
  return [
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    ...u16be(fakeHeight),
    ...u16be(fakeWidth),
    0x03,
    0x01,
    0x11,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ]
}

function jpegWithApp1(
  width: number,
  height: number,
  app1Payload: number[],
): Uint8Array {
  return concatBytes(
    [0xff, 0xd8],
    jpegSegment(0xe1, app1Payload),
    [0xff],
    sof0Segment(width, height),
    [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9],
  )
}

function webpHeader(
  fourcc: string,
  chunkSize: number,
  totalLength: number,
): Uint8Array {
  const bytes = new Uint8Array(totalLength)
  bytes.set([0x52, 0x49, 0x46, 0x46], 0)
  bytes.set(u32le(totalLength - 8), 4)
  bytes.set([0x57, 0x45, 0x42, 0x50], 8)
  bytes.set([...fourcc].map((char) => char.charCodeAt(0)), 12)
  bytes.set(u32le(chunkSize), 16)
  return bytes
}

function vp8xHeader(width: number, height: number): Uint8Array {
  const bytes = webpHeader('VP8X', 10, 30)
  bytes.set(u24le(width - 1), 24)
  bytes.set(u24le(height - 1), 27)
  return bytes
}

function vp8Header(width: number, height: number): Uint8Array {
  const bytes = webpHeader('VP8 ', 10, 30)
  bytes.set([0x9d, 0x01, 0x2a], 23)
  bytes.set(u16le(width & 0x3fff), 26)
  bytes.set(u16le(height & 0x3fff), 28)
  return bytes
}

function vp8lHeader(width: number, height: number): Uint8Array {
  const bytes = webpHeader('VP8L', 5, 25)
  bytes[20] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  bytes.set(u32le(bits), 21)
  return bytes
}

describe('image header detection and dimensions', () => {
  it('mendeteksi tipe dari magic bytes', () => {
    expect(detectImageType(pngHeader(10, 10))).toBe('png')
    expect(detectImageType(jpegWithApp1(10, 10, [0x01, 0x02]))).toBe('jpeg')
    expect(detectImageType(vp8xHeader(10, 10))).toBe('webp')
    expect(detectImageType(Uint8Array.from([0x3c, 0x73, 0x76, 0x67]))).toBeNull()
  })

  it('membaca dimensi PNG, JPEG, dan WebP', () => {
    expect(parseImageDimensions(pngHeader(120, 80), 'png')).toEqual({
      width: 120,
      height: 80,
    })
    expect(parseImageDimensions(jpegWithApp1(640, 480, [0x00]), 'jpeg')).toEqual({
      width: 640,
      height: 480,
    })
    expect(parseImageDimensions(vp8xHeader(300, 200), 'webp')).toEqual({
      width: 300,
      height: 200,
    })
    expect(parseImageDimensions(vp8Header(800, 600), 'webp')).toEqual({
      width: 800,
      height: 600,
    })
    expect(parseImageDimensions(vp8lHeader(333, 222), 'webp')).toEqual({
      width: 333,
      height: 222,
    })
  })

  it('menolak header PNG yang terpotong atau bukan IHDR', () => {
    expect(parseImageDimensions(pngHeader(10, 10).slice(0, 20), 'png')).toBeNull()
    expect(parseImageDimensions(pngHeader(10, 10).slice(0, 32), 'png')).toBeNull()

    const notIhdr = pngHeader(10, 10)
    notIhdr[12] = 0x41
    expect(parseImageDimensions(notIhdr, 'png')).toBeNull()
  })

  it('menolak header WebP VP8/VP8L/VP8X yang terpotong', () => {
    expect(parseImageDimensions(vp8xHeader(10, 10).slice(0, 24), 'webp')).toBeNull()
    expect(parseImageDimensions(vp8Header(10, 10).slice(0, 28), 'webp')).toBeNull()
    expect(parseImageDimensions(vp8lHeader(10, 10).slice(0, 22), 'webp')).toBeNull()
  })
})

describe('validateImageBlob', () => {
  it('menerima PNG valid dan menolak yang melewati batas', async () => {
    const valid = await validateImageBlob(
      imageBlob(pngHeader(100, 200), 'image/png'),
      'image/png',
    )
    expect(valid).toMatchObject({
      ok: true,
      info: { mime: 'image/png', format: 'png', width: 100, height: 200 },
    })

    const tooWide = await validateImageBlob(
      imageBlob(pngHeader(MAX_IMAGE_EDGE + 1, 10), 'image/png'),
      'image/png',
    )
    expect(tooWide).toMatchObject({ ok: false, code: 'DIMENSION_TOO_LARGE' })

    const tooManyPixels = await validateImageBlob(
      imageBlob(pngHeader(6000, 5000), 'image/png'),
      'image/png',
    )
    expect(tooManyPixels).toMatchObject({ ok: false, code: 'PIXELS_TOO_HIGH' })

    const exactLimit = await validateImageBlob(
      imageBlob(pngHeader(5000, 5000), 'image/png'),
      'image/png',
    )
    expect(exactLimit).toMatchObject({ ok: true })
  })

  it('menolak SVG/HTML yang disamarkan sebagai gambar', async () => {
    const svg = await validateImageBlob(
      new Blob(
        ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
        { type: 'image/jpeg' },
      ),
      'image/jpeg',
    )
    expect(svg).toMatchObject({ ok: false, code: 'UNSUPPORTED_TYPE' })

    const html = await validateImageBlob(
      new Blob(['<html><body>bukan gambar</body></html>'], { type: 'image/png' }),
      'image/png',
    )
    expect(html).toMatchObject({ ok: false, code: 'UNSUPPORTED_TYPE' })
  })

  it('menolak MIME di luar allowlist, file kosong, dan MIME tidak cocok', async () => {
    const gif = await validateImageBlob(
      imageBlob(pngHeader(10, 10), 'image/gif'),
      'image/gif',
    )
    expect(gif).toMatchObject({ ok: false, code: 'UNSUPPORTED_TYPE' })

    const empty = await validateImageBlob(
      new Blob([], { type: 'image/jpeg' }),
      'image/jpeg',
    )
    expect(empty).toMatchObject({ ok: false, code: 'EMPTY_FILE' })

    const mismatch = await validateImageBlob(
      imageBlob(pngHeader(10, 10), 'image/png'),
      'image/jpeg',
    )
    expect(mismatch).toMatchObject({ ok: false, code: 'TYPE_MISMATCH' })
  })

  it('menolak file melebihi batas byte tanpa membaca header', async () => {
    const oversized = {
      size: MAX_IMAGE_BYTES + 1,
      slice: () => {
        throw new Error('header tidak boleh dibaca untuk file terlalu besar')
      },
    } as unknown as Blob

    const result = await validateImageBlob(oversized, 'image/jpeg')
    expect(result).toMatchObject({ ok: false, code: 'FILE_TOO_LARGE' })
  })

  it('menolak header JPEG/PNG yang terpotong atau rusak', async () => {
    const truncatedPng = await validateImageBlob(
      imageBlob(pngHeader(10, 10).slice(0, 20), 'image/png'),
      'image/png',
    )
    expect(truncatedPng).toMatchObject({ ok: false, code: 'INVALID_HEADER' })

    const truncatedJpeg = await validateImageBlob(
      imageBlob(
        Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x00]),
        'image/jpeg',
      ),
      'image/jpeg',
    )
    expect(truncatedJpeg).toMatchObject({ ok: false, code: 'INVALID_HEADER' })
  })
})

describe('JPEG marker parser', () => {
  it('melewati FF C0 palsu di dalam APP1 dan memakai SOF0 utama', async () => {
    const payload = fakeSofInApp1Payload(10, 10)
    const real = jpegWithApp1(1000, 800, payload)

    expect(parseImageDimensions(real, 'jpeg')).toEqual({
      width: 1000,
      height: 800,
    })

    const result = await validateImageBlob(
      imageBlob(real, 'image/jpeg'),
      'image/jpeg',
    )
    expect(result).toMatchObject({
      ok: true,
      info: { width: 1000, height: 800 },
    })
  })

  it('menolak JPEG dengan dimensi SOF0 utama di atas batas piksel', async () => {
    const payload = fakeSofInApp1Payload(10, 10)
    const bomb = jpegWithApp1(6000, 5000, payload)

    expect(parseImageDimensions(bomb, 'jpeg')).toEqual({
      width: 6000,
      height: 5000,
    })

    const result = await validateImageBlob(
      imageBlob(bomb, 'image/jpeg'),
      'image/jpeg',
    )
    expect(result).toMatchObject({ ok: false, code: 'PIXELS_TOO_HIGH' })
  })

  it('berhenti di SOS/EOI jika SOF tidak ditemukan', () => {
    const noSof = concatBytes(
      [0xff, 0xd8],
      jpegSegment(0xe0, [0x00, 0x10]),
      [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00],
      [0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10],
      [0xff, 0xd9],
    )
    expect(parseImageDimensions(noSof, 'jpeg')).toBeNull()
  })
})
