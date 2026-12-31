import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/core/compression.ts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/core/compression.ts')>()
  return {
    ...actual,
    encodeJpegFromBlob: vi.fn(),
  }
})

vi.mock('../../src/core/imageMetadata.ts', () => ({
  inspectImageMetadata: vi.fn(),
}))

import { CompressionError, encodeJpegFromBlob } from '../../src/core/compression.ts'
import { inspectImageMetadata } from '../../src/core/imageMetadata.ts'
import {
  JpgExportError,
  exportPageToJpg,
  verifyCleanJpgMetadata,
} from '../../src/core/jpgExport.ts'
import type { ScannedPage } from '../../src/core/session.ts'

const encodeMock = vi.mocked(encodeJpegFromBlob)
const inspectMock = vi.mocked(inspectImageMetadata)

const technicalEntries = [
  {
    id: 'jfif:jfifversion',
    block: 'jfif',
    key: 'JFIFVersion',
    label: 'Versi JFIF',
    value: '1.01',
    sensitive: false,
  },
  {
    id: 'jfif:xresolution',
    block: 'jfif',
    key: 'XResolution',
    label: 'Resolusi X',
    value: '72',
    sensitive: false,
  },
  {
    id: 'jfif:yresolution',
    block: 'jfif',
    key: 'YResolution',
    label: 'Resolusi Y',
    value: '72',
    sensitive: false,
  },
]

function makePage(overrides: Partial<ScannedPage> = {}): ScannedPage {
  return {
    id: 'page-1',
    sourceType: 'image',
    originalMeta: { name: 'scan-01.png' },
    blob: new Blob(['halaman-asli'], { type: 'image/png' }),
    width: 800,
    height: 600,
    rotation: 0,
    filter: 'original',
    redactions: [],
    ...overrides,
  }
}

function mockEncoded(overrides: Record<string, unknown> = {}): void {
  encodeMock.mockResolvedValue({
    blob: new Blob(['jpeg-bersih'], { type: 'image/jpeg' }),
    width: 800,
    height: 600,
    quality: 0.7,
    targetBytes: 200_000,
    targetMet: true,
    scaleSteps: 1,
    ...overrides,
  } as Awaited<ReturnType<typeof encodeJpegFromBlob>>)
}

beforeEach(() => {
  encodeMock.mockReset()
  inspectMock.mockReset()
  inspectMock.mockResolvedValue(technicalEntries)
  mockEncoded()
})

describe('verifikasi metadata JPEG', () => {
  it('tidak menggagalkan tag teknis JFIF dan resolusi', async () => {
    await expect(
      verifyCleanJpgMetadata(new Blob(['jpeg'], { type: 'image/jpeg' })),
    ).resolves.toBeUndefined()
  })

  it('menolak JPEG yang masih memiliki metadata sensitif', async () => {
    inspectMock.mockResolvedValue([
      ...technicalEntries,
      {
        id: 'gps:gpslatitude',
        block: 'gps',
        key: 'GPSLatitude',
        label: 'Latitude GPS',
        value: '-6.2',
        sensitive: true,
      },
    ])

    await expect(
      verifyCleanJpgMetadata(new Blob(['jpeg'], { type: 'image/jpeg' })),
    ).rejects.toMatchObject({ code: 'METADATA_UNSAFE' })
  })
})

describe('exportPageToJpg', () => {
  it('mengekspor halaman dengan nama aman tanpa menimpa blob sumber', async () => {
    const page = makePage()
    const originalBlob = page.blob
    const fixedDate = new Date(2026, 0, 2, 3, 4)

    const result = await exportPageToJpg(page, {
      preset: '200KB',
      filenameBase: '..\\..\\laporan\u200e.pdf',
      now: fixedDate,
    })

    expect(result.filename).toBe('laporan.pdf.jpg')
    expect(result.filename.endsWith('.jpg')).toBe(true)
    expect(result.filename).not.toContain('..')
    expect(result.filename).not.toContain('/')
    expect(result.filename).not.toContain('\\')
    expect(result.filename).not.toMatch(/watermark|koordinat|password/i)
    expect(result.pageCount).toBe(1)
    expect(result.targetBytes).toBe(200_000)
    expect(result.targetMet).toBe(true)
    expect(result.width).toBe(800)
    expect(result.height).toBe(600)
    expect(result.blob.type).toBe('image/jpeg')
    expect(encodeMock).toHaveBeenCalledWith(originalBlob, {
      targetBytes: 200_000,
      signal: undefined,
    })
    expect(inspectMock).toHaveBeenCalledWith(result.blob)
    expect(page.blob).toBe(originalBlob)
    expect(await originalBlob.text()).toBe('halaman-asli')
  })

  it('memakai nama file default yang bersih dari metadata halaman', async () => {
    const result = await exportPageToJpg(makePage(), { preset: 'original' })
    expect(result.filename).toBe('scan-01.jpg')
    expect(result.targetBytes).toBeNull()
    expect(result.targetMet).toBe(true)
    expect(encodeMock).toHaveBeenCalledWith(expect.any(Blob), {
      targetBytes: undefined,
      signal: undefined,
    })
  })

  it('meneruskan targetMet false dan ukuran target secara jujur', async () => {
    mockEncoded({ targetMet: false, targetBytes: 200_000 })
    const result = await exportPageToJpg(makePage(), { preset: '200KB' })
    expect(result.targetMet).toBe(false)
    expect(result.targetBytes).toBe(200_000)
    expect(result.preset).toBe('200KB')
  })

  it('memetakan pembatalan kompresi menjadi JpgExportError CANCELLED', async () => {
    encodeMock.mockRejectedValue(
      new CompressionError('CANCELLED', 'Ekspor dibatalkan.'),
    )
    await expect(exportPageToJpg(makePage())).rejects.toMatchObject({
      code: 'CANCELLED',
    })
  })

  it('menolak halaman tanpa blob valid sebelum kompresi', async () => {
    const emptyPage = makePage({
      blob: new Blob([], { type: 'image/png' }),
    })
    await expect(exportPageToJpg(emptyPage)).rejects.toBeInstanceOf(
      JpgExportError,
    )
    expect(encodeMock).not.toHaveBeenCalled()
  })
})
