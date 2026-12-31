import { describe, expect, it } from 'vitest'
import { PDFDocument } from '@carboneio/pdf-lib'
import {
  PdfImportError,
  assertPdfByteBudget,
  assertPdfPageCountAllowed,
  calculatePdfRenderDimensions,
  importPdfToPages,
} from '../../src/core/pdfImport.ts'
import {
  MAX_SESSION_PAGES,
  MAX_SESSION_TOTAL_BYTES,
  createDocumentSession,
  type ScannedPage,
} from '../../src/core/session.ts'

function makePage(id: string): ScannedPage {
  return {
    id,
    sourceType: 'image',
    originalMeta: { name: `${id}.png` },
    blob: new Blob([new Uint8Array(16)], { type: 'image/png' }),
    width: 10,
    height: 10,
    rotation: 0,
    filter: 'original',
    redactions: [],
  }
}

async function createValidPdf(pageCount = 1): Promise<Blob> {
  const doc = await PDFDocument.create()
  for (let index = 0; index < pageCount; index += 1) {
    doc.addPage([200, 300])
  }
  const bytes = await doc.save()
  return new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })
}

describe('calculatePdfRenderDimensions', () => {
  it('membatasi sisi terpanjang dan menjaga rasio halaman', () => {
    expect(calculatePdfRenderDimensions(400, 800)).toEqual({
      width: 1000,
      height: 2000,
      scale: 2.5,
    })
    expect(calculatePdfRenderDimensions(800, 400)).toEqual({
      width: 2000,
      height: 1000,
      scale: 2.5,
    })
    expect(calculatePdfRenderDimensions(4000, 2000)).toEqual({
      width: 2000,
      height: 1000,
      scale: 0.5,
    })
  })

  it('menolak dimensi tidak valid', () => {
    expect(() => calculatePdfRenderDimensions(0, 100)).toThrow(PdfImportError)
    expect(() => calculatePdfRenderDimensions(100, Number.NaN)).toThrow(
      PdfImportError,
    )
  })
})

describe('batas impor PDF', () => {
  it('menolak jumlah halaman yang melebihi sisa slot secara eksplisit', () => {
    const session = createDocumentSession('sesi-1')
    for (let index = 0; index < MAX_SESSION_PAGES - 2; index += 1) {
      session.pages.push(makePage(`page-${index}`))
    }

    expect(() => assertPdfPageCountAllowed(2, session)).not.toThrow()
    try {
      assertPdfPageCountAllowed(3, session)
      throw new Error('seharusnya gagal')
    } catch (error) {
      expect(error).toBeInstanceOf(PdfImportError)
      expect((error as PdfImportError).code).toBe('TOO_MANY_PAGES')
      expect((error as Error).message).toContain('3 halaman')
    }
  })

  it('memeriksa anggaran byte total secara inkremental', () => {
    expect(() =>
      assertPdfByteBudget(
        MAX_SESSION_TOTAL_BYTES - 10,
        10,
      ),
    ).not.toThrow()
    expect(() =>
      assertPdfByteBudget(
        MAX_SESSION_TOTAL_BYTES - 10,
        11,
      ),
    ).toThrowError(PdfImportError)
    try {
      assertPdfByteBudget(MAX_SESSION_TOTAL_BYTES, 1)
    } catch (error) {
      expect((error as PdfImportError).code).toBe('SESSION_TOO_LARGE')
    }
  })
})

describe('importPdfToPages validasi awal', () => {
  it('menolak file kosong dan signature bukan PDF', async () => {
    const session = createDocumentSession('sesi-1')

    await expect(
      importPdfToPages(new Blob([]), { session }),
    ).rejects.toMatchObject({ code: 'EMPTY_FILE' })

    await expect(
      importPdfToPages(new Blob(['bukan pdf'], { type: 'application/pdf' }), {
        session,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' })
  })

  it('menolak PDF rusak sebelum tahap render', async () => {
    const session = createDocumentSession('sesi-1')

    await expect(
      importPdfToPages(
        new Blob(['%PDF-1.7\nrusak total'], { type: 'application/pdf' }),
        { session },
      ),
    ).rejects.toMatchObject({ code: 'CORRUPT_PDF' })
  })

  it('menolak sesi penuh dengan TOO_MANY_PAGES sebelum memuat pdfjs', async () => {
    const session = createDocumentSession('sesi-1')
    for (let index = 0; index < MAX_SESSION_PAGES; index += 1) {
      session.pages.push(makePage(`page-${index}`))
    }
    const pdf = await createValidPdf(1)

    await expect(importPdfToPages(pdf, { session })).rejects.toMatchObject({
      code: 'TOO_MANY_PAGES',
    })
  })

  it('menghormati pembatalan sebelum tahap render', async () => {
    const session = createDocumentSession('sesi-1')
    const pdf = await createValidPdf(1)
    const controller = new AbortController()
    controller.abort()

    await expect(
      importPdfToPages(pdf, { session, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})
