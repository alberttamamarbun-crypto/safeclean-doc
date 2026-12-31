import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ImageMetadataError,
  inspectImageMetadata,
  stripImageMetadata,
  compareImageMetadata,
} from '../../src/core/imageMetadata.ts'
import { MAX_IMAGE_BYTES } from '../../src/core/imageValidation.ts'

const encoder = new TextEncoder()

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function u32le(value: number): number[] {
  return [
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ]
}

function align4(value: number): number {
  return (value + 3) & ~3
}

interface TiffEntrySpec {
  tag: number
  type: number
  count: number
  data: Uint8Array
}

function asciiEntry(tag: number, text: string): TiffEntrySpec {
  const data = encoder.encode(`${text}\0`)
  return { tag, type: 2, count: data.length, data }
}

function longEntry(tag: number, value: number): TiffEntrySpec {
  return { tag, type: 4, count: 1, data: Uint8Array.from(u32le(value)) }
}

function rationalEntry(
  tag: number,
  values: ReadonlyArray<readonly [number, number]>,
): TiffEntrySpec {
  const bytes: number[] = []
  for (const [numerator, denominator] of values) {
    bytes.push(...u32le(numerator), ...u32le(denominator))
  }
  return { tag, type: 5, count: values.length, data: Uint8Array.from(bytes) }
}

function buildTiff(): Uint8Array {
  const exifSpecs: TiffEntrySpec[] = [
    asciiEntry(0x9003, '2024:05:06 07:08:09'),
    asciiEntry(0x9004, '2024:05:06 07:08:09'),
    longEntry(0xa002, 640),
    longEntry(0xa003, 480),
  ]
  const gpsSpecs: TiffEntrySpec[] = [
    asciiEntry(0x0001, 'S'),
    rationalEntry(0x0002, [
      [6, 1],
      [12, 1],
      [30, 1],
    ]),
    asciiEntry(0x0003, 'E'),
    rationalEntry(0x0004, [
      [106, 1],
      [49, 1],
      [0, 1],
    ]),
  ]

  const ifd0BaseSpecs: TiffEntrySpec[] = [
    asciiEntry(0x010f, 'SafeCam'),
    asciiEntry(0x0110, 'SC-9000'),
    asciiEntry(0x0131, 'MetaClean <script>alert(1)</script>'),
    asciiEntry(0x0132, '2024:05:06 07:08:09'),
    asciiEntry(0x013b, 'Budi <img src=x onerror=alert(1)>'),
    asciiEntry(0x8298, '(c) Budi'),
  ]

  const ifd0Offset = 8
  const exifOffset = ifd0Offset + 2 + (ifd0BaseSpecs.length + 2) * 12 + 4
  const gpsOffset = exifOffset + 2 + exifSpecs.length * 12 + 4
  const dataStart = gpsOffset + 2 + gpsSpecs.length * 12 + 4

  const ifd0Specs: TiffEntrySpec[] = [
    ...ifd0BaseSpecs,
    longEntry(0x8769, exifOffset),
    longEntry(0x8825, gpsOffset),
  ]

  function allocate(specs: TiffEntrySpec[]): TiffEntrySpec[] {
    return [...specs].sort((left, right) => left.tag - right.tag)
  }

  const ifd0Records = allocate(ifd0Specs)
  const exifRecords = allocate(exifSpecs)
  const gpsRecords = allocate(gpsSpecs)
  const dataOffsets = new Map<TiffEntrySpec, number>()
  let cursor = align4(dataStart)

  for (const specs of [ifd0Records, exifRecords, gpsRecords]) {
    for (const spec of specs) {
      if (spec.data.length > 4) {
        cursor = align4(cursor)
        dataOffsets.set(spec, cursor)
        cursor += spec.data.length
      }
    }
  }

  const total = align4(cursor)
  const tiff = new Uint8Array(total)
  tiff.set(encoder.encode('II'), 0)
  tiff[2] = 0x2a
  tiff[3] = 0x00
  tiff.set(u32le(8), 4)

  function writeIfdWithData(
    offset: number,
    specs: TiffEntrySpec[],
  ): void {
    const count = specs.length
    tiff[offset] = count & 0xff
    tiff[offset + 1] = (count >>> 8) & 0xff
    let position = offset + 2
    for (const spec of specs) {
      tiff[position] = spec.tag & 0xff
      tiff[position + 1] = (spec.tag >>> 8) & 0xff
      tiff[position + 2] = spec.type & 0xff
      tiff[position + 3] = (spec.type >>> 8) & 0xff
      tiff.set(u32le(spec.count), position + 4)

      if (spec.data.length <= 4) {
        tiff.fill(0, position + 8, position + 12)
        tiff.set(spec.data, position + 8)
      } else {
        const dataOffset = dataOffsets.get(spec)
        if (dataOffset === undefined) {
          throw new Error('offset data TIFF tidak dihitung')
        }
        tiff.set(u32le(dataOffset), position + 8)
        tiff.set(spec.data, dataOffset)
      }
      position += 12
    }
    tiff.set(u32le(0), position)
  }

  writeIfdWithData(ifd0Offset, ifd0Records)
  writeIfdWithData(exifOffset, exifRecords)
  writeIfdWithData(gpsOffset, gpsRecords)
  return tiff
}

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const length = payload.length + 2
  const result = new Uint8Array(4 + payload.length)
  result[0] = 0xff
  result[1] = marker
  result[2] = (length >>> 8) & 0xff
  result[3] = length & 0xff
  result.set(payload, 4)
  return result
}

function buildJpeg(withExif: boolean, width = 640, height = 480): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.from([0xff, 0xd8])]

  if (withExif) {
    const tiff = buildTiff()
    const payload = new Uint8Array(6 + tiff.length)
    payload.set(encoder.encode('Exif\0\0'), 0)
    payload.set(tiff, 6)
    parts.push(segment(0xe1, payload))
  }

  const sof = new Uint8Array(9)
  sof[0] = 8
  sof[1] = (height >>> 8) & 0xff
  sof[2] = height & 0xff
  sof[3] = (width >>> 8) & 0xff
  sof[4] = width & 0xff
  sof[5] = 1
  sof[6] = 1
  sof[7] = 0x11
  sof[8] = 0
  parts.push(segment(0xc0, sof))
  parts.push(Uint8Array.from([0xff, 0xd9]))
  return concatBytes(parts)
}

function blobFrom(bytes: Uint8Array, type: string): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return new Blob([buffer], { type })
}

const originalCreateObjectURL = (
  URL as unknown as { createObjectURL?: (blob: Blob) => string }
).createObjectURL
const originalRevokeObjectURL = (
  URL as unknown as { revokeObjectURL?: (url: string) => void }
).revokeObjectURL

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  const urlRecord = URL as unknown as Record<string, unknown>
  if (originalCreateObjectURL) {
    urlRecord.createObjectURL = originalCreateObjectURL
  } else {
    Reflect.deleteProperty(URL, 'createObjectURL')
  }
  if (originalRevokeObjectURL) {
    urlRecord.revokeObjectURL = originalRevokeObjectURL
  } else {
    Reflect.deleteProperty(URL, 'revokeObjectURL')
  }
})

describe('imageMetadata', () => {
  it('membaca metadata EXIF/GPS dan mempertahankan payload XSS secara literal', async () => {
    const blob = blobFrom(buildJpeg(true), 'image/jpeg')
    const entries = await inspectImageMetadata(blob)
    const byId = new Map(entries.map((entry) => [entry.id, entry]))

    expect(byId.get('ifd0:Make')?.value).toBe('SafeCam')
    expect(byId.get('ifd0:Model')?.value).toBe('SC-9000')
    expect(byId.get('ifd0:Artist')?.value).toContain(
      '<img src=x onerror=alert(1)>',
    )
    expect(byId.get('ifd0:Software')?.value).toContain(
      '<script>alert(1)</script>',
    )
    expect(byId.get('ifd0:Artist')?.sensitive).toBe(true)
    expect(byId.get('exif:DateTimeOriginal')?.sensitive).toBe(true)
    expect(byId.get('exif:DateTimeOriginal')?.value).toContain('2024')
    expect(entries.some((entry) => entry.block === 'gps')).toBe(true)
    expect(
      entries.some(
        (entry) => entry.key.toLowerCase().includes('latitude') && entry.sensitive,
      ),
    ).toBe(true)
  })

  it('menolak file kosong dan file melebihi batas ukuran sebelum parsing', async () => {
    await expect(inspectImageMetadata(new Blob([]))).rejects.toMatchObject({
      name: 'ImageMetadataError',
      code: 'INVALID_INPUT',
    })

    const oversized = new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)], {
      type: 'image/jpeg',
    })
    await expect(inspectImageMetadata(oversized)).rejects.toBeInstanceOf(
      ImageMetadataError,
    )
    await expect(inspectImageMetadata(oversized)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('membandingkan metadata sebelum dan sesudah', async () => {
    const before = blobFrom(buildJpeg(true), 'image/jpeg')
    const after = blobFrom(buildJpeg(false), 'image/jpeg')
    const comparison = await compareImageMetadata(before, after)
    expect(comparison.kind).toBe('image')
    expect(comparison.beforeCount).toBeGreaterThan(0)
    expect(comparison.afterCount).toBe(0)
    expect(comparison.remainingSensitive).toHaveLength(0)
    expect(comparison.verified).toBe(true)
  })

  it('menghapus metadata dengan re-encode Canvas dan membersihkan objek sementara', async () => {
    const cleanBlob = blobFrom(buildJpeg(false), 'image/jpeg')
    const imageInstances: Array<{ src: string; removed: string[] }> = []
    let canvasWidth = 0
    let canvasHeight = 0
    const drawImage = vi.fn()
    const fillRect = vi.fn()
    const toBlob = vi.fn(
      (callback: BlobCallback, type?: string, _quality?: number) => {
        expect(type).toBe('image/jpeg')
        callback(cleanBlob)
      },
    )

    class FakeImage {
      naturalWidth = 640
      naturalHeight = 480
      decoding = ''
      src = ''
      removed: string[] = []

      constructor() {
        imageInstances.push(this)
      }

      async decode(): Promise<void> {
        await Promise.resolve()
      }

      removeAttribute(name: string): void {
        this.removed.push(name)
        if (name === 'src') this.src = ''
      }
    }

    const canvas = {
      get width() {
        return canvasWidth
      },
      set width(value: number) {
        canvasWidth = value
      },
      get height() {
        return canvasHeight
      },
      set height(value: number) {
        canvasHeight = value
      },
      getContext: vi.fn(() => ({
        fillStyle: '',
        fillRect,
        drawImage,
      })),
      toBlob,
    }

    const createElement = vi.fn(() => canvas)
    vi.stubGlobal('document', { createElement })
    vi.stubGlobal('Image', FakeImage)
    const createObjectURL = vi.fn(() => 'blob:mock-image')
    const revokeObjectURL = vi.fn()
    const urlRecord = URL as unknown as Record<string, unknown>
    urlRecord.createObjectURL = createObjectURL
    urlRecord.revokeObjectURL = revokeObjectURL

    const input = blobFrom(buildJpeg(true), 'image/jpeg')
    const result = await stripImageMetadata(input)

    expect(result.info).toMatchObject({
      mime: 'image/jpeg',
      format: 'jpeg',
      width: 640,
      height: 480,
    })
    expect(result.blob.size).toBeGreaterThan(0)
    expect(createElement).toHaveBeenCalledWith('canvas')
    expect(fillRect).toHaveBeenCalledWith(0, 0, 640, 480)
    expect(drawImage).toHaveBeenCalledTimes(1)
    expect(toBlob).toHaveBeenCalledTimes(1)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-image')
    expect(imageInstances[0]?.removed).toContain('src')
    expect(imageInstances[0]?.src).toBe('')
    expect(canvasWidth).toBe(0)
    expect(canvasHeight).toBe(0)
  })
})
