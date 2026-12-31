import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/core/imageMetadata.ts', () => ({
  inspectImageMetadata: vi.fn(),
}))

import { inspectImageMetadata } from '../../src/core/imageMetadata.ts'
import {
  DocumentWatermarkError,
  applyWatermarkToBlob,
  renderWatermarkLayer,
} from '../../src/core/documentWatermark.ts'
import {
  DEFAULT_WATERMARK_CONFIG,
  type WatermarkConfig,
} from '../../src/core/watermark.ts'
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
} from '../../src/core/imageValidation.ts'
import type { MetadataEntry } from '../../src/core/metadataSummary.ts'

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

const inputJpeg = (): Blob => blobFrom(buildJpeg(640, 480), 'image/jpeg')
const inputPng = (): Blob => blobFrom(buildPng(640, 480), 'image/png')
const outputPng = (): Blob => blobFrom(buildPng(640, 480), 'image/png')
const outputJpeg = (): Blob => blobFrom(buildJpeg(640, 480), 'image/jpeg')

const config: WatermarkConfig = {
  ...DEFAULT_WATERMARK_CONFIG,
  text: 'HANYA UNTUK VERIFIKASI',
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

beforeEach(() => {
  vi.mocked(inspectImageMetadata).mockReset()
  vi.mocked(inspectImageMetadata).mockResolvedValue([])
})

interface HarnessOptions {
  outputBlob?: Blob | null
  imageWidth?: number
  imageHeight?: number
  decodeReject?: boolean
  contextNull?: boolean
}

function setupHarness(options: HarnessOptions = {}) {
  const output = options.outputBlob === undefined ? outputPng() : options.outputBlob
  const imageWidth = options.imageWidth ?? 640
  const imageHeight = options.imageHeight ?? 480

  let canvasWidth = 0
  let canvasHeight = 0
  let capturedToBlobType: string | undefined
  let capturedToBlobQuality: number | undefined

  const fillRect = vi.fn()
  const drawImage = vi.fn()
  const fillText = vi.fn()
  const translate = vi.fn()
  const rotate = vi.fn()
  const save = vi.fn()
  const restore = vi.fn()
  const context = {
    fillStyle: '',
    globalAlpha: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    fillRect,
    drawImage,
    fillText,
    translate,
    rotate,
    save,
    restore,
  }
  const toBlob = vi.fn(
    (callback: BlobCallback, type?: string, quality?: number) => {
      capturedToBlobType = type
      capturedToBlobQuality = quality
      callback(output)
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
    getContext: vi.fn((_type: string) => {
      if (options.contextNull) return null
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

  const createObjectURL = vi.fn(() => 'blob:mock-watermark')
  const revokeObjectURL = vi.fn()
  const urlRecord = URL as unknown as Record<string, unknown>
  urlRecord.createObjectURL = createObjectURL
  urlRecord.revokeObjectURL = revokeObjectURL

  return {
    outputBlob: output,
    fillRect,
    drawImage,
    fillText,
    translate,
    rotate,
    save,
    restore,
    toBlob,
    canvas,
    createElement,
    imageInstances,
    createObjectURL,
    revokeObjectURL,
    context,
    get capturedToBlobType(): string | undefined {
      return capturedToBlobType
    },
    get capturedToBlobQuality(): number | undefined {
      return capturedToBlobQuality
    },
    get canvasWidth(): number {
      return canvasWidth
    },
    get canvasHeight(): number {
      return canvasHeight
    },
  }
}

describe('renderWatermarkLayer', () => {
  it('menggambar placement dengan gaya dan konfigurasi yang sama untuk pratinjau/ekspor', () => {
    const harness = setupHarness()
    const centerConfig: WatermarkConfig = {
      ...config,
      layout: 'center',
      angleDeg: -20,
      opacity: 0.25,
      color: 'gray',
    }

    const placements = renderWatermarkLayer(
      harness.context as unknown as CanvasRenderingContext2D,
      640,
      480,
      centerConfig,
    )

    expect(placements).toHaveLength(1)
    expect(harness.context.fillStyle).toBe('#64748b')
    expect(harness.context.globalAlpha).toBe(0.25)
    expect(harness.context.textAlign).toBe('center')
    expect(harness.context.textBaseline).toBe('middle')
    expect(harness.translate).toHaveBeenCalledWith(320, 240)
    expect(harness.rotate).toHaveBeenCalledWith((-20 * Math.PI) / 180)
    expect(harness.fillText).toHaveBeenCalledTimes(1)
    expect(harness.fillText).toHaveBeenCalledWith(
      centerConfig.text,
      0,
      0,
      placements[0]?.maxWidth,
    )
    expect(harness.save).toHaveBeenCalled()
    expect(harness.restore).toHaveBeenCalled()
  })
})

describe('applyWatermarkToBlob', () => {
  it('mempertahankan PNG lossless pada jalur pasca-redaksi, menggambar ke piksel, dan membersihkan resource', async () => {
    const harness = setupHarness()
    const input = inputJpeg()

    const result = await applyWatermarkToBlob(input, config, {
      sourceWasRedacted: true,
    })

    expect(result.blob).toBe(harness.outputBlob)
    expect(result.info).toMatchObject({
      mime: 'image/png',
      format: 'png',
      width: 640,
      height: 480,
      bytes: harness.outputBlob?.size,
    })
    expect(harness.capturedToBlobType).toBe('image/png')
    expect(harness.capturedToBlobQuality).toBeUndefined()
    expect(harness.fillRect).toHaveBeenCalledWith(0, 0, 640, 480)
    expect(harness.drawImage).toHaveBeenCalledWith(
      harness.imageInstances[0],
      0,
      0,
      640,
      480,
    )
    expect(harness.fillText.mock.calls.length).toBeGreaterThan(1)
    for (const call of harness.fillText.mock.calls) {
      expect(call[0]).toBe(config.text)
    }
    expect(inspectImageMetadata).toHaveBeenCalledWith(harness.outputBlob)

    expect(harness.createObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:mock-watermark')
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.imageInstances[0]?.src).toBe('')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('memakai JPEG kualitas 0.92 untuk input JPEG yang belum diredaksi', async () => {
    const harness = setupHarness({ outputBlob: outputJpeg() })

    const result = await applyWatermarkToBlob(inputJpeg(), config, {
      sourceWasRedacted: false,
    })

    expect(result.info).toMatchObject({ mime: 'image/jpeg', format: 'jpeg' })
    expect(harness.capturedToBlobType).toBe('image/jpeg')
    expect(harness.capturedToBlobQuality).toBe(0.92)
    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('mempertahankan PNG untuk input PNG yang belum diredaksi', async () => {
    const harness = setupHarness()

    const result = await applyWatermarkToBlob(inputPng(), config, {
      sourceWasRedacted: false,
    })

    expect(result.info).toMatchObject({ mime: 'image/png', format: 'png' })
    expect(harness.capturedToBlobType).toBe('image/png')
    expect(harness.capturedToBlobQuality).toBeUndefined()
  })

  it('menginfer MIME dari header saat blob.type kosong', async () => {
    const harness = setupHarness()
    const input = blobFrom(buildJpeg(640, 480), '')

    const result = await applyWatermarkToBlob(input, config, {
      sourceWasRedacted: true,
    })

    expect(result.info).toMatchObject({ mime: 'image/png', format: 'png' })
    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('menolak teks kosong sebelum decode', async () => {
    const harness = setupHarness()

    await expect(
      applyWatermarkToBlob(
        inputJpeg(),
        { ...config, text: '   ' },
        { sourceWasRedacted: true },
      ),
    ).rejects.toMatchObject({ code: 'EMPTY_TEXT' })

    expect(harness.createObjectURL).not.toHaveBeenCalled()
    expect(harness.imageInstances).toHaveLength(0)
    expect(harness.createElement).not.toHaveBeenCalled()
  })

  it('menolak input tidak valid sebelum decode', async () => {
    const harness = setupHarness()
    const invalid = new Blob([new Uint8Array([1, 2, 3, 4])], {
      type: 'image/png',
    })

    await expect(
      applyWatermarkToBlob(invalid, config, { sourceWasRedacted: true }),
    ).rejects.toBeInstanceOf(DocumentWatermarkError)
    await expect(
      applyWatermarkToBlob(invalid, config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(harness.createObjectURL).not.toHaveBeenCalled()
  })

  it('menolak output terlalu besar tanpa fallback/retry JPEG pada jalur redaksi', async () => {
    const oversized = new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)], {
      type: 'image/png',
    })
    const harness = setupHarness({ outputBlob: oversized })

    await expect(
      applyWatermarkToBlob(inputJpeg(), config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'OUTPUT_TOO_LARGE' })

    expect(harness.toBlob).toHaveBeenCalledTimes(1)
    expect(harness.capturedToBlobType).toBe('image/png')
    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('menangani toBlob null sebagai ENCODE_FAILED dan tetap membersihkan resource', async () => {
    const harness = setupHarness({ outputBlob: null })

    await expect(
      applyWatermarkToBlob(inputJpeg(), config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'ENCODE_FAILED' })

    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:mock-watermark')
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('menangani getContext 2d null sebagai ENCODE_FAILED dan tetap membersihkan resource', async () => {
    const harness = setupHarness({ contextNull: true })

    await expect(
      applyWatermarkToBlob(inputJpeg(), config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'ENCODE_FAILED' })

    expect(harness.createObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:mock-watermark')
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.imageInstances[0]?.src).toBe('')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
    expect(harness.toBlob).not.toHaveBeenCalled()
  })

  it('membersihkan URL dan image saat decode gagal', async () => {
    const harness = setupHarness({ decodeReject: true })

    await expect(
      applyWatermarkToBlob(inputJpeg(), config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'DECODE_FAILED' })

    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:mock-watermark')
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
      applyWatermarkToBlob(inputJpeg(), config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'DIMENSION_TOO_LARGE' })

    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.createElement).not.toHaveBeenCalled()
  })

  it('menolak keluaran yang tidak valid sebagai OUTPUT_INVALID', async () => {
    const harness = setupHarness({
      outputBlob: new Blob([new Uint8Array(10)], { type: 'image/png' }),
    })

    await expect(
      applyWatermarkToBlob(inputJpeg(), config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'OUTPUT_INVALID' })

    expect(inspectImageMetadata).not.toHaveBeenCalled()
    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })

  it('menolak keluaran dengan metadata sensitif sebagai OUTPUT_METADATA_UNSAFE', async () => {
    const harness = setupHarness()
    const sensitiveEntry: MetadataEntry = {
      id: 'gps:gpslatitude',
      block: 'gps',
      key: 'gpsLatitude',
      label: 'Latitude GPS',
      value: '-6.2',
      sensitive: true,
    }
    vi.mocked(inspectImageMetadata).mockResolvedValue([sensitiveEntry])

    await expect(
      applyWatermarkToBlob(inputJpeg(), config, { sourceWasRedacted: true }),
    ).rejects.toMatchObject({ code: 'OUTPUT_METADATA_UNSAFE' })

    expect(harness.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(harness.imageInstances[0]?.removed).toContain('src')
    expect(harness.canvasWidth).toBe(0)
    expect(harness.canvasHeight).toBe(0)
  })
})
