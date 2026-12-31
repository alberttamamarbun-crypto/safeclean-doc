import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DocumentRedactionError,
  applyRedactionsToBlob,
} from '../../src/core/documentRedaction.ts'
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
} from '../../src/core/imageValidation.ts'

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

function buildJpeg(width: number, height: number): Uint8Array {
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
  return concatBytes([
    Uint8Array.from([0xff, 0xd8]),
    segment(0xc0, sof),
    Uint8Array.from([0xff, 0xd9]),
  ])
}

function writeU32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff
  bytes[offset + 1] = (value >>> 16) & 0xff
  bytes[offset + 2] = (value >>> 8) & 0xff
  bytes[offset + 3] = value & 0xff
}

function buildPng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  writeU32BE(bytes, 8, 13)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  writeU32BE(bytes, 16, width)
  writeU32BE(bytes, 20, height)
  bytes[24] = 8
  bytes[25] = 2
  return bytes
}

function blobFrom(bytes: Uint8Array, type: string): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return new Blob([buffer], { type })
}

function pixelAt(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): number[] {
  const index = (y * width + x) * 4
  return Array.from(data.slice(index, index + 4))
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

interface HarnessOptions {
  outputBlob?: Blob | null
  imageWidth?: number
  imageHeight?: number
  decodeReject?: boolean
}

function setupHarness(options: HarnessOptions = {}) {
  const outputBlob =
    options.outputBlob === undefined
      ? blobFrom(buildPng(640, 480), 'image/png')
      : options.outputBlob
  const imageWidth = options.imageWidth ?? 640
  const imageHeight = options.imageHeight ?? 480

  let canvasWidth = 0
  let canvasHeight = 0
  let paintedPixels: Uint8ClampedArray | null = null
  let capturedContextOptions: unknown = null
  let capturedToBlobType: string | undefined

  const fillRect = vi.fn()
  const drawImage = vi.fn()
  const getImageData = vi.fn(
    (_sx: number, _sy: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4).fill(200),
      width,
      height,
    }),
  )
  const putImageData = vi.fn(
    (imageData: { data: Uint8ClampedArray }) => {
      paintedPixels = new Uint8ClampedArray(imageData.data)
    },
  )
  const context = {
    fillStyle: '',
    fillRect,
    drawImage,
    getImageData,
    putImageData,
  }
  const toBlob = vi.fn(
    (callback: BlobCallback, type?: string, _quality?: number) => {
      capturedToBlobType = type
      callback(outputBlob)
    },
  )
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
    getContext: vi.fn((_type: string, contextOptions?: unknown) => {
      capturedContextOptions = contextOptions
      return context
    }),
    toBlob,
  }

  const createElement = vi.fn(() => canvas)
  vi.stubGlobal('document', { createElement })

  const imageInstances: Array<{
    naturalWidth: number
    naturalHeight: number
    decoding: string
    src: string
    removed: string[]
  }> = []

  class FakeImage {
    naturalWidth = imageWidth
    naturalHeight = imageHeight
    decoding = ''
    src = ''
    removed: string[] = []

    constructor() {
      imageInstances.push(this)
    }

    async decode(): Promise<void> {
      if (options.decodeReject) {
        throw new Error('decode failed')
      }
      await Promise.resolve()
    }

    removeAttribute(name: string): void {
      this.removed.push(name)
      if (name === 'src') this.src = ''
    }
  }

  vi.stubGlobal('Image', FakeImage)

  const createObjectURL = vi.fn(() => 'blob:mock-redaction')
  const revokeObjectURL = vi.fn()
  const urlRecord = URL as unknown as Record<string, unknown>
  urlRecord.createObjectURL = createObjectURL
  urlRecord.revokeObjectURL = revokeObjectURL

  return {
    outputBlob,
    fillRect,
    drawImage,
    getImageData,
    putImageData,
    toBlob,
    canvas,
    createElement,
    imageInstances,
    createObjectURL,
    revokeObjectURL,
    get paintedPixels(): Uint8ClampedArray | null {
      return paintedPixels
    },
    get capturedContextOptions(): unknown {
      return capturedContextOptions
    },
    get capturedToBlobType(): string | undefined {
      return capturedToBlobType
    },
    get canvasWidth(): number {
      return canvasWidth
    },
    get canvasHeight(): number {
      return canvasHeight
    },
  }
}

const inputJpeg = (): Blob => blobFrom(buildJpeg(640, 480), 'image/jpeg')

describe('applyRedactionsToBlob', () => {
  it('merasterisasi sensor ke PNG, menghitung piksel, dan membersihkan resource', async () => {
    const harness = setupHarness()
    const input = inputJpeg()

    const result = await applyRedactionsToBlob(input, [
      { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    ])

    expect(result.blob).toBe(harness.outputBlob)
    expect(result.info).toMatchObject({
      mime: 'image/png',
      format: 'png',
      width: 640,
      height: 480,
      bytes: harness.outputBlob?.size,
    })
    expect(result.regions).toEqual([
      { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    ])
    expect(harness.createElement).toHaveBeenCalledWith('canvas')
    expect(harness.capturedContextOptions).toEqual({
      willReadFrequently: true,
    })
    expect(harness.capturedToBlobType).toBe('image/png')
    expect(harness.fillRect).toHaveBeenCalledWith(0, 0, 640, 480)
    expect(harness.drawImage).toHaveBeenCalledWith(
      harness.imageInstances[0],
      0,
      0,
      640,
      480,
    )

    const painted = harness.paintedPixels
    expect(painted).not.toBeNull()
    if (painted) {
      expect(pixelAt(painted, 640, 160, 120)).toEqual([0, 0, 0, 255])
      expect(pixelAt(painted, 640, 479, 359)).toEqual([0, 0, 0, 255])
      expect(pixelAt(painted, 640, 159, 120)).toEqual([200, 200, 200, 200])
      expect(pixelAt(painted, 640, 0, 0)).toEqual([200, 200, 200, 200])
    }

    expect(harness.createObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:mock-redaction')
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.imageInstances[0]?.src).toBe('')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('menolak daftar region kosong atau seluruhnya di luar gambar', async () => {
    const harness = setupHarness()
    const input = inputJpeg()

    await expect(applyRedactionsToBlob(input, [])).rejects.toMatchObject({
      name: 'DocumentRedactionError',
      code: 'INVALID_REGION',
    })
    await expect(
      applyRedactionsToBlob(input, [
        { x: 2, y: 2, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toMatchObject({ code: 'INVALID_REGION' })

    expect(harness.createObjectURL).not.toHaveBeenCalled()
    expect(harness.imageInstances).toHaveLength(0)
    expect(harness.createElement).not.toHaveBeenCalled()
  })

  it('menolak input yang tidak valid sebelum decode', async () => {
    const harness = setupHarness()
    const invalid = new Blob([new Uint8Array([1, 2, 3, 4])], {
      type: 'image/png',
    })

    await expect(
      applyRedactionsToBlob(invalid, [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toBeInstanceOf(DocumentRedactionError)
    await expect(
      applyRedactionsToBlob(invalid, [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(harness.createObjectURL).not.toHaveBeenCalled()
  })

  it('menginfer MIME dari header saat blob.type kosong', async () => {
    const harness = setupHarness()
    const input = blobFrom(buildJpeg(640, 480), '')

    const result = await applyRedactionsToBlob(input, [
      { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    ])

    expect(result.info).toMatchObject({ mime: 'image/png', format: 'png' })
    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('menangani toBlob null sebagai ENCODE_FAILED dan tetap membersihkan resource', async () => {
    const harness = setupHarness({ outputBlob: null })

    await expect(
      applyRedactionsToBlob(inputJpeg(), [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toMatchObject({ code: 'ENCODE_FAILED' })

    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:mock-redaction')
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('menolak keluaran melebihi batas ukuran sebagai OUTPUT_TOO_LARGE', async () => {
    const oversized = new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)], {
      type: 'image/png',
    })
    const harness = setupHarness({ outputBlob: oversized })

    await expect(
      applyRedactionsToBlob(inputJpeg(), [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toMatchObject({ code: 'OUTPUT_TOO_LARGE' })

    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('menolak keluaran PNG yang tidak valid sebagai OUTPUT_INVALID', async () => {
    const harness = setupHarness({
      outputBlob: new Blob([new Uint8Array(10)], { type: 'image/png' }),
    })

    await expect(
      applyRedactionsToBlob(inputJpeg(), [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toMatchObject({ code: 'OUTPUT_INVALID' })

    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('membersihkan URL dan image saat decode gagal', async () => {
    const harness = setupHarness({ decodeReject: true })

    await expect(
      applyRedactionsToBlob(inputJpeg(), [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toMatchObject({ code: 'DECODE_FAILED' })

    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:mock-redaction')
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.imageInstances[0]?.src).toBe('')
    expect(harness.createElement).not.toHaveBeenCalled()
  })

  it('menolak dimensi hasil decode yang terlalu besar', async () => {
    const harness = setupHarness({
      imageWidth: MAX_IMAGE_EDGE + 1,
      imageHeight: 100,
    })

    await expect(
      applyRedactionsToBlob(inputJpeg(), [
        { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      ]),
    ).rejects.toMatchObject({ code: 'DIMENSION_TOO_LARGE' })

    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.createElement).not.toHaveBeenCalled()
  })
})
