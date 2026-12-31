import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName } from '@carboneio/pdf-lib'
import {
  PdfExportError,
  buildPdfFromPages,
  sanitizePdfFilename,
} from '../../src/core/pdfExport.ts'
import { inspectPdfMetadata } from '../../src/core/pdfMetadata.ts'
import type { ScannedPage } from '../../src/core/session.ts'

const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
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

function makePngBlob(): Blob {
  return new Blob([base64ToBytes(PNG_1X1_BASE64)], { type: 'image/png' })
}

function makeJpegBlob(): Blob {
  return new Blob([base64ToBytes(JPEG_1X1_BASE64)], { type: 'image/jpeg' })
}

function makePage(
  id: string,
  blob: Blob,
  overrides: Partial<ScannedPage> = {},
): ScannedPage {
  return {
    id,
    sourceType: 'image',
    originalMeta: { name: `${id}.png` },
    blob,
    width: 1,
    height: 1,
    rotation: 0,
    filter: 'original',
    redactions: [],
    ...overrides,
  }
}

describe('sanitizePdfFilename', () => {
  const fixedDate = new Date(2026, 0, 2, 3, 4)

  it('menghasilkan fallback deterministik saat input kosong', () => {
    expect(sanitizePdfFilename('', fixedDate)).toBe(
      'dokumen-20260102-0304.pdf',
    )
    expect(sanitizePdfFilename(undefined, fixedDate)).toBe(
      'dokumen-20260102-0304.pdf',
    )
    expect(sanitizePdfFilename('   ...   ', fixedDate)).toBe(
      'dokumen-20260102-0304.pdf',
    )
  })

  it('menghapus karakter kontrol, BiDi, path traversal, dan ekstensi ganda', () => {
    const raw = `..\\..\\${String.fromCharCode(0)}la\u200epor\u202ean.PDF.pdf`
    const result = sanitizePdfFilename(raw, fixedDate)
    expect(result).toBe('laporan.pdf')
    expect(result).not.toMatch(/[\u0000-\u001f\u200e\u202e]/)
    expect(result).not.toContain('/')
    expect(result).not.toContain('\\')
    expect(result).not.toContain('..')
    expect(result.match(/\.pdf/gi)).toHaveLength(1)

    const traversal = sanitizePdfFilename('../../etc/passwd', fixedDate)
    expect(traversal).toBe('etc passwd.pdf')
    expect(traversal).not.toContain('..')
    expect(traversal).not.toContain('/')
  })

  it('menangani nama terlarang Windows', () => {
    expect(sanitizePdfFilename('CON', fixedDate)).toBe('dokumen-CON.pdf')
    expect(sanitizePdfFilename('nul.pdf', fixedDate)).toBe(
      'dokumen-nul.pdf',
    )
    expect(sanitizePdfFilename('COM1', fixedDate)).toBe(
      'dokumen-COM1.pdf',
    )
    expect(sanitizePdfFilename('lpt9', fixedDate)).toBe(
      'dokumen-lpt9.pdf',
    )
  })

  it('membuang titik/spasi tepi dan membatasi panjang nama', () => {
    expect(sanitizePdfFilename('  laporan .  ', fixedDate)).toBe(
      'laporan.pdf',
    )
    const longName = `${'a'.repeat(200)}.PDF`
    const result = sanitizePdfFilename(longName, fixedDate)
    expect(result).toHaveLength(84)
    expect(result.endsWith('.pdf')).toBe(true)
    expect(result).toBe(`${'a'.repeat(80)}.pdf`)
  })
})

describe('buildPdfFromPages', () => {
  it('menggabungkan PNG dan JPEG nyata lalu memverifikasi metadata akhir kosong', async () => {
    const pdfBlob = await buildPdfFromPages([
      makePage('png-page', makePngBlob()),
      makePage('jpeg-page', makeJpegBlob()),
    ])

    expect(pdfBlob.type).toBe('application/pdf')
    expect(pdfBlob.size).toBeGreaterThan(100)
    const bytes = new Uint8Array(await pdfBlob.arrayBuffer())
    expect(String.fromCharCode(...bytes.slice(0, 5))).toBe('%PDF-')

    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(doc.getPageCount()).toBe(2)
    expect(doc.getTitle()).toBeUndefined()
    expect(doc.getAuthor()).toBeUndefined()
    expect(doc.getSubject()).toBeUndefined()
    expect(doc.getKeywords()).toBeUndefined()
    expect(doc.getProducer()).toBeUndefined()
    expect(doc.getCreator()).toBeUndefined()
    expect(doc.getCreationDate()).toBeUndefined()
    expect(doc.getModificationDate()).toBeUndefined()
    expect(doc.catalog.get(PDFName.of('Metadata'))).toBeUndefined()

    const metadata = await inspectPdfMetadata(pdfBlob)
    expect(metadata).toEqual([])
  })

  it('menolak halaman tersensor yang bukan PNG lossless', async () => {
    await expect(
      buildPdfFromPages([
        makePage('redacted-jpeg', makeJpegBlob(), {
          redactions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
        }),
      ]),
    ).rejects.toMatchObject({ code: 'REDACTED_NOT_PNG' })
  })

  it('menolak WebP dan format lain secara eksplisit', async () => {
    const webpHeader = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42,
      0x50, 0x56, 0x50, 0x38, 0x20,
    ])
    await expect(
      buildPdfFromPages([
        makePage(
          'webp-page',
          new Blob([webpHeader], { type: 'image/webp' }),
        ),
      ]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_PAGE_FORMAT' })
  })

  it('menolak dokumen kosong dan halaman berlebih', async () => {
    await expect(buildPdfFromPages([])).rejects.toMatchObject({
      code: 'EMPTY_DOCUMENT',
    })

    const tooMany = Array.from({ length: 21 }, (_, index) =>
      makePage(`page-${index}`, makePngBlob()),
    )
    await expect(buildPdfFromPages(tooMany)).rejects.toMatchObject({
      code: 'TOO_MANY_PAGES',
    })
  })

  it('mengembalikan PdfExportError dengan pesan yang dapat ditampilkan', async () => {
    try {
      await buildPdfFromPages([
        makePage(
          'text',
          new Blob(['bukan gambar'], { type: 'text/plain' }),
        ),
      ])
      throw new Error('seharusnya gagal')
    } catch (error) {
      expect(error).toBeInstanceOf(PdfExportError)
      expect((error as PdfExportError).code).toBe('UNSUPPORTED_PAGE_FORMAT')
      expect((error as Error).message.length).toBeGreaterThan(0)
    }
  })
})
