import { MAX_SESSION_PAGES, type ScannedPage } from './session.ts'
import { stripPdfMetadata } from './pdfMetadata.ts'
import { detectImageType } from './imageValidation.ts'

const A4_SHORT_EDGE = 595.28
const A4_LONG_EDGE = 841.89
const PAGE_MARGIN = 24
const MAX_PDF_FILENAME_BASE_LENGTH = 80
const WINDOWS_RESERVED_NAME =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

export const MAX_EXPORT_PDF_BYTES = 80 * 1024 * 1024

export type PdfExportErrorCode =
  | 'EMPTY_DOCUMENT'
  | 'TOO_MANY_PAGES'
  | 'INVALID_PAGE'
  | 'UNSUPPORTED_PAGE_FORMAT'
  | 'REDACTED_NOT_PNG'
  | 'PDF_TOO_LARGE'
  | 'LOAD_FAILED'
  | 'BUILD_FAILED'
  | 'METADATA_VERIFY_FAILED'

export class PdfExportError extends Error {
  readonly code: PdfExportErrorCode

  constructor(code: PdfExportErrorCode, message: string) {
    super(message)
    this.name = 'PdfExportError'
    this.code = code
  }
}

type PdfLibModule = typeof import('@carboneio/pdf-lib')

async function loadPdfLib(): Promise<PdfLibModule> {
  try {
    return await import('@carboneio/pdf-lib')
  } catch {
    throw new PdfExportError(
      'LOAD_FAILED',
      'Pustaka PDF lokal tidak dapat dimuat. Coba muat ulang halaman.',
    )
  }
}

function padTwo(value: number, length: number): string {
  return String(value).padStart(length, '0')
}

function formatFallbackFilename(now: Date): string {
  const year = now.getFullYear()
  const month = padTwo(now.getMonth() + 1, 2)
  const day = padTwo(now.getDate(), 2)
  const hour = padTwo(now.getHours(), 2)
  const minute = padTwo(now.getMinutes(), 2)
  return `dokumen-${year}${month}${day}-${hour}${minute}.pdf`
}

function normalizeDeclaredMime(blob: Blob): string {
  return blob.type.split(';')[0]?.trim().toLowerCase() ?? ''
}

export function sanitizePdfFilename(input?: string, now = new Date()): string {
  const fallback = formatFallbackFilename(now)
  if (typeof input !== 'string') return fallback

  let base = input.normalize('NFKC')
  base = base.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  base = base.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
  base = base.replace(/[\u200b-\u200d\ufeff]/g, '')
  base = base.replace(/[<>:"/\\|?*]/g, ' ')
  base = base.replace(/\.{2,}/g, '')
  base = base.replace(/\s+/g, ' ').trim()
  base = base.replace(/(?:\.pdf)+$/i, '').trim()
  base = base.replace(/^[.\s]+|[.\s]+$/g, '')
  base = base.replace(/-{2,}/g, '-')

  if (!base) return fallback

  const stem = base.split('.')[0]?.trim() ?? ''
  if (WINDOWS_RESERVED_NAME.test(stem) || WINDOWS_RESERVED_NAME.test(base)) {
    base = `dokumen-${base}`
  }

  base = base.slice(0, MAX_PDF_FILENAME_BASE_LENGTH)
  base = base.replace(/^[.\s]+|[.\s]+$/g, '')
  if (!base) return fallback

  return `${base}.pdf`
}

async function detectPageFormat(
  page: ScannedPage,
): Promise<'png' | 'jpeg'> {
  if (!(page.blob instanceof Blob) || page.blob.size <= 0) {
    throw new PdfExportError(
      'INVALID_PAGE',
      'Ada halaman yang tidak memiliki data gambar valid.',
    )
  }

  let header: Uint8Array
  try {
    header = new Uint8Array(
      await page.blob.slice(0, 16).arrayBuffer(),
    )
  } catch {
    throw new PdfExportError(
      'INVALID_PAGE',
      'Header gambar halaman tidak dapat dibaca.',
    )
  }

  const detected = detectImageType(header)
  if (detected !== 'png' && detected !== 'jpeg') {
    throw new PdfExportError(
      'UNSUPPORTED_PAGE_FORMAT',
      'Format halaman tidak didukung untuk ekspor PDF. Gunakan PNG atau JPG.',
    )
  }

  if (page.redactions.length > 0) {
    if (normalizeDeclaredMime(page.blob) !== 'image/png' || detected !== 'png') {
      throw new PdfExportError(
        'REDACTED_NOT_PNG',
        'Halaman yang sudah disensor wajib berupa PNG lossless sebelum diekspor.',
      )
    }
  }

  return detected
}

async function verifyPdfMetadataClean(
  blob: Blob,
  lib: PdfLibModule,
): Promise<void> {
  let doc: Awaited<ReturnType<PdfLibModule['PDFDocument']['load']>>
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    doc = await lib.PDFDocument.load(bytes, {
      updateMetadata: false,
      ignoreEncryption: false,
    })
  } catch {
    throw new PdfExportError(
      'METADATA_VERIFY_FAILED',
      'Hasil PDF tidak dapat diverifikasi ulang.',
    )
  }

  const forbidden: Array<[string, unknown]> = [
    ['Title', doc.getTitle()],
    ['Author', doc.getAuthor()],
    ['Subject', doc.getSubject()],
    ['Keywords', doc.getKeywords()],
    ['Producer', doc.getProducer()],
    ['Creator', doc.getCreator()],
    ['CreationDate', doc.getCreationDate()],
    ['ModDate', doc.getModificationDate()],
  ]

  for (const [field, value] of forbidden) {
    if (value !== undefined) {
      throw new PdfExportError(
        'METADATA_VERIFY_FAILED',
        `Verifikasi metadata gagal: ${field} masih tersisa pada PDF.`,
      )
    }
  }

  if (doc.catalog.get(lib.PDFName.of('Metadata')) !== undefined) {
    throw new PdfExportError(
      'METADATA_VERIFY_FAILED',
      'Verifikasi metadata gagal: stream XMP /Metadata masih tersisa.',
    )
  }

  const infoNote = doc.context.trailerInfo.Info
  const info = doc.context.lookupMaybe(infoNote, lib.PDFDict)
  if (info && info.keys().length > 0) {
    throw new PdfExportError(
      'METADATA_VERIFY_FAILED',
      'Verifikasi metadata gagal: dictionary Info PDF masih berisi data.',
    )
  }
}

export async function buildPdfFromPages(
  pages: readonly ScannedPage[],
): Promise<Blob> {
  if (pages.length === 0) {
    throw new PdfExportError(
      'EMPTY_DOCUMENT',
      'Belum ada halaman untuk diekspor.',
    )
  }
  if (pages.length > MAX_SESSION_PAGES) {
    throw new PdfExportError(
      'TOO_MANY_PAGES',
      `Jumlah halaman melebihi batas ${MAX_SESSION_PAGES}.`,
    )
  }

  let totalInputBytes = 0
  for (const page of pages) {
    if (!(page.blob instanceof Blob) || page.blob.size <= 0) {
      throw new PdfExportError(
        'INVALID_PAGE',
        'Ada halaman yang tidak memiliki data gambar valid.',
      )
    }
    totalInputBytes += page.blob.size
    if (totalInputBytes > MAX_EXPORT_PDF_BYTES) {
      throw new PdfExportError(
        'PDF_TOO_LARGE',
        'Total ukuran halaman melebihi batas aman ekspor PDF.',
      )
    }
  }

  const lib = await loadPdfLib()
  let pdfDoc: Awaited<ReturnType<PdfLibModule['PDFDocument']['create']>>
  try {
    pdfDoc = await lib.PDFDocument.create()
  } catch {
    throw new PdfExportError(
      'BUILD_FAILED',
      'PDF gabungan gagal dibuat. Coba lagi.',
    )
  }

  for (const page of pages) {
    const format = await detectPageFormat(page)
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await page.blob.arrayBuffer())
    } catch {
      throw new PdfExportError(
        'INVALID_PAGE',
        'Isi gambar halaman tidak dapat dibaca.',
      )
    }

    try {
      const embedded =
        format === 'png'
          ? await pdfDoc.embedPng(bytes)
          : await pdfDoc.embedJpg(bytes)
      const imageWidth = embedded.width
      const imageHeight = embedded.height
      if (
        !Number.isFinite(imageWidth) ||
        !Number.isFinite(imageHeight) ||
        imageWidth <= 0 ||
        imageHeight <= 0
      ) {
        throw new Error('invalid dimensions')
      }

      const landscape = imageWidth > imageHeight
      const pageWidth = landscape ? A4_LONG_EDGE : A4_SHORT_EDGE
      const pageHeight = landscape ? A4_SHORT_EDGE : A4_LONG_EDGE
      const availableWidth = pageWidth - PAGE_MARGIN * 2
      const availableHeight = pageHeight - PAGE_MARGIN * 2
      const scale = Math.min(
        availableWidth / imageWidth,
        availableHeight / imageHeight,
      )
      const drawWidth = imageWidth * scale
      const drawHeight = imageHeight * scale
      const x = (pageWidth - drawWidth) / 2
      const y = (pageHeight - drawHeight) / 2

      const pdfPage = pdfDoc.addPage([pageWidth, pageHeight])
      pdfPage.drawImage(embedded, {
        x,
        y,
        width: drawWidth,
        height: drawHeight,
      })
    } catch (error) {
      if (error instanceof PdfExportError) throw error
      throw new PdfExportError(
        'UNSUPPORTED_PAGE_FORMAT',
        'Gambar halaman tidak dapat di-embed ke PDF. Pastikan format PNG atau JPG valid.',
      )
    }
  }

  let savedBytes: Uint8Array
  try {
    savedBytes = await pdfDoc.save()
  } catch {
    throw new PdfExportError(
      'BUILD_FAILED',
      'PDF gabungan gagal disimpan. Coba lagi.',
    )
  }

  const rawBlob = new Blob([new Uint8Array(savedBytes)], {
    type: 'application/pdf',
  })
  if (rawBlob.size > MAX_EXPORT_PDF_BYTES) {
    throw new PdfExportError(
      'PDF_TOO_LARGE',
      'Ukuran PDF hasil melebihi batas aman ekspor.',
    )
  }

  let cleanedBlob: Blob
  try {
    const stripped = await stripPdfMetadata(rawBlob)
    if (!stripped.comparison.verified || stripped.after.length > 0) {
      throw new Error('metadata verification failed')
    }
    cleanedBlob = stripped.blob
  } catch {
    throw new PdfExportError(
      'METADATA_VERIFY_FAILED',
      'Metadata PDF hasil ekspor tidak dapat diverifikasi bersih. Unduhan dibatalkan.',
    )
  }

  await verifyPdfMetadataClean(cleanedBlob, lib)

  if (cleanedBlob.size > MAX_EXPORT_PDF_BYTES) {
    throw new PdfExportError(
      'PDF_TOO_LARGE',
      'Ukuran PDF hasil melebihi batas aman ekspor.',
    )
  }

  return new Blob([cleanedBlob], { type: 'application/pdf' })
}
