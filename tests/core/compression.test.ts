import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CompressionError,
  EXPORT_PRESET_TARGETS,
  MAX_PDF_COMPRESSION_ROUNDS,
  calculatePageBudget,
  calculateScaleDimensions,
  encodeJpegFromBlob,
  formatDecimalBytes,
  getPresetTargetBytes,
} from '../../src/core/compression.ts'

const JPEG_1X1_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAEf/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EB//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EB//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EB//2Q=='

function base64ToBytes(value: string): ArrayBuffer {
  const decoded = atob(value)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index)
  }
  return bytes.buffer
}

function makeJpegBlob(): Blob {
  return new Blob([base64ToBytes(JPEG_1X1_BASE64)], { type: 'image/jpeg' })
}

interface MockContext {
  fillRect: ReturnType<typeof vi.fn>
  drawImage: ReturnType<typeof vi.fn>
  imageSmoothingEnabled: boolean
  imageSmoothingQuality: string
  fillStyle: string
}

interface MockCanvas {
  width: number
  height: number
  getContext: () => MockContext
  toBlob: (
    callback: (blob: Blob | null) => void,
    type?: string,
    quality?: number,
  ) => void
}

class MockImage {
  static instances: MockImage[] = []
  naturalWidth = 3000
  naturalHeight = 2000
  decoding = ''
  src = ''
  removed = false

  constructor() {
    MockImage.instances.push(this)
  }

  async decode(): Promise<void> {}

  removeAttribute(name: string): void {
    if (name === 'src') this.removed = true
  }
}

function installMockDom(): {
  canvases: MockCanvas[]
  contexts: MockContext[]
  createObjectUrl: ReturnType<typeof vi.spyOn>
  revokeObjectUrl: ReturnType<typeof vi.spyOn>
} {
  const canvases: MockCanvas[] = []
  const contexts: MockContext[] = []
  MockImage.instances = []

  vi.stubGlobal('Image', MockImage)
  vi.stubGlobal('document', {
    createElement: (tag: string): MockCanvas => {
      if (tag !== 'canvas') throw new Error(`unexpected element ${tag}`)
      const context: MockContext = {
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        fillStyle: '',
      }
      const canvas: MockCanvas = {
        width: 0,
        height: 0,
        getContext: () => context,
        toBlob: (callback, _type, quality) => {
          const effectiveQuality = quality ?? 0.92
          const size = Math.max(
            1,
            Math.round(canvas.width * effectiveQuality * 100),
          )
          callback(
            new Blob([new Uint8Array(size)], { type: 'image/jpeg' }),
          )
        },
      }
      canvases.push(canvas)
      contexts.push(context)
      return canvas
    },
  })

  const createObjectUrl = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:mock-image')
  const revokeObjectUrl = vi
    .spyOn(URL, 'revokeObjectURL')
    .mockImplementation(() => {})
  return { canvases, contexts, createObjectUrl, revokeObjectUrl }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('kompresi preset dan anggaran', () => {
  it('memakai target desimal aman untuk setiap preset', () => {
    expect(EXPORT_PRESET_TARGETS).toEqual({
      '200KB': 200_000,
      '500KB': 500_000,
      '1MB': 1_000_000,
    })
    expect(getPresetTargetBytes('original')).toBeNull()
    expect(getPresetTargetBytes('200KB')).toBe(200_000)
    expect(getPresetTargetBytes('500KB')).toBe(500_000)
    expect(getPresetTargetBytes('1MB')).toBe(1_000_000)
    expect(formatDecimalBytes(200_000)).toBe('200 KB')
    expect(formatDecimalBytes(500_000)).toBe('500 KB')
    expect(formatDecimalBytes(1_000_000)).toBe('1 MB')
  })

  it('menurunkan anggaran per halaman tiap putaran dan menjaga batas minimum', () => {
    const first = calculatePageBudget(200_000, 4, 0)
    const second = calculatePageBudget(200_000, 4, 1)
    const third = calculatePageBudget(200_000, 4, 2)
    expect(first).toBeGreaterThan(second)
    expect(second).toBeGreaterThan(third)
    expect(calculatePageBudget(1_000, 20, 2)).toBe(1024)
    expect(() => calculatePageBudget(0, 1, 0)).toThrow(CompressionError)
    expect(MAX_PDF_COMPRESSION_ROUNDS).toBeGreaterThanOrEqual(3)
  })

  it('menghitung dimensi skala dengan sisi panjang sebagai acuan', () => {
    expect(calculateScaleDimensions(4000, 3000, 2000)).toEqual({
      width: 2000,
      height: 1500,
    })
    expect(calculateScaleDimensions(800, 600, 2000)).toEqual({
      width: 800,
      height: 600,
    })
  })
})

describe('encodeJpegFromBlob', () => {
  it('mengekspor kualitas asli tanpa target dan membersihkan resource', async () => {
    const { canvases, contexts, createObjectUrl, revokeObjectUrl } =
      installMockDom()

    const result = await encodeJpegFromBlob(makeJpegBlob())

    expect(result.targetMet).toBe(true)
    expect(result.quality).toBe(0.95)
    expect(result.width).toBe(3000)
    expect(result.height).toBe(2000)
    expect(result.scaleSteps).toBe(1)
    expect(result.blob.type).toBe('image/jpeg')
    expect(canvases[0]?.width).toBe(0)
    expect(canvases[0]?.height).toBe(0)
    expect(contexts[0]?.fillRect).toHaveBeenCalled()
    expect(contexts[0]?.drawImage).toHaveBeenCalled()
    expect(MockImage.instances[0]?.removed).toBe(true)
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:mock-image')
  })

  it('mencari kualitas secara biner sampai target tercapai', async () => {
    const { canvases, revokeObjectUrl } = installMockDom()

    const result = await encodeJpegFromBlob(makeJpegBlob(), {
      targetBytes: 80_000,
    })

    expect(result.targetMet).toBe(true)
    expect(result.blob.size).toBeLessThanOrEqual(80_000)
    expect(result.quality).toBeGreaterThanOrEqual(0.25)
    expect(result.quality).toBeLessThanOrEqual(0.92)
    expect(result.scaleSteps).toBe(1)
    expect(result.width).toBe(2000)
    expect(canvases[0]?.width).toBe(0)
    expect(revokeObjectUrl).toHaveBeenCalled()
  })

  it('mengembalikan targetMet false secara jujur saat target mustahil', async () => {
    const { canvases, revokeObjectUrl } = installMockDom()

    const result = await encodeJpegFromBlob(makeJpegBlob(), {
      targetBytes: 1,
    })

    expect(result.targetMet).toBe(false)
    expect(result.scaleSteps).toBeLessThanOrEqual(6)
    expect(result.width).toBeGreaterThanOrEqual(480)
    expect(result.blob.size).toBeGreaterThan(1)
    expect(canvases[0]?.width).toBe(0)
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1)
  })

  it('menolak segera saat sinyal sudah dibatalkan tanpa membuat object URL', async () => {
    const { createObjectUrl } = installMockDom()
    const controller = new AbortController()
    controller.abort()

    await expect(
      encodeJpegFromBlob(makeJpegBlob(), { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(createObjectUrl).not.toHaveBeenCalled()
  })
})
