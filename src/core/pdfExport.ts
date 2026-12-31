import {
  CompressionError,
  calculatePageBudget,
  encodeJpegFromBlob,
  getPresetTargetBytes,
  MAX_PDF_COMPRESSION_ROUNDS,
} from './compression.ts'
import { sanitizeExportFilename as sanitizeExportFilenameBase } from './exportFilename.ts'
import { MAX_EXPORT_PDF_BYTES } from './exportLimits.ts'
import { detectImageType } from './imageValidation.ts'
import {
  encryptPdfBlob,
  PdfEncryptionError,
  validatePdfPassword,
} from './pdfEncryption.ts'
import { stripPdfMetadata } from './pdfMetadata.ts'
import { MAX_SESSION_PAGES, type ExportPreset, type ScannedPage } from './session.ts'

export { sanitizeExportFilename } from './exportFilename.ts'
export { MAX_EXPORT_PDF_BYTES } from './exportLimits.ts'

const A4_SHORT_EDGE = 595.28
const A4_LONG_EDGE = 841.89
const PAGE_MARGIN = 24

export type PdfExportErrorCode =
  | 'CANCELLED'
  | 'EMPTY_DOCUMENT'
  | 'TOO_MANY_PAGES'
  | 'INVALID_PAGE'
  | 'INVALID_PRESET'
  | 'INVALID_PASSWORD'
  | 'UNSUPPORTED_PAGE_FORMAT'
  | 'REDACTED_NOT_PNG'
  | 'COMPRESSION_FAILED'
  | 'PDF_TOO_LARGE'
  | 'LOAD_FAILED'
  | 'BUILD_FAILED'
  | 'METADATA_VERIFY_FAILED'
  | 'ENCRYPTION_FAILED'

export class PdfExportError extends Error {
  readonly code: PdfExportErrorCode

  constructor(code: PdfExportErrorCode, message: string) {
    super(message)
    this.name = 'PdfExportError'
    this.code = code
  }
}

export interface PdfExportProgress {
  round: number
  roundCount: number
  completed: number
  total: number
}

export interface PdfExportOptions {
  preset?: ExportPreset
  password?: string
  signal?: AbortSignal
  onProgress?: (progress: PdfExportProgress) => void
}

export interface PdfExportResult {
  blob: Blob
  preset: ExportPreset
  targetBytes: number | null
  targetMet: boolean
  encrypted: boolean
  pageCount: number
}

type PdfLibModule = typeof import('@carboneio/pdf-lib')

interface PreparedPdfImage {
  bytes: Uint8Array
  format: 'png' | 'jpeg'
}

interface FinalizedPdf {
  blob: Blob
  encrypted: boolean
}

interface VerifiedExportPreset {
  preset: ExportPreset
  targetBytes: number | null
}

function sanitizePdfFilename(input?: string, now = new Date()): string {
  return sanitizeExportFilenameBase(input, 'pdf', now)
}

export { sanitizePdfFilename }

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new PdfExportError('CANCELLED', 'Ekspor dibatalkan.')
  }
}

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

function resolvePreset(preset: ExportPreset): VerifiedExportPreset {
  let targetBytes: number | null
  try {
    targetBytes = getPresetTargetBytes(preset)
  } catch {
    throw new PdfExportError('INVALID_PRESET', 'Preset ekspor tidak dikenal.')
  }
  return { preset, targetBytes }
}

function normalizeDeclaredMime(blob: Blob): string {
  return blob.type.split(';')[0]?.trim().toLowerCase() ?? ''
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
    header = new Uint8Array(await page.blob.slice(0, 16).arrayBuffer())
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

async function assemblePdfFromImages(
  images: readonly PreparedPdfImage[],
  lib: PdfLibModule,
  signal?: AbortSignal,
): Promise<Blob> {
  let pdfDoc: Awaited<ReturnType<PdfLibModule['PDFDocument']['create']>>
  try {
    pdfDoc = await lib.PDFDocument.create()
  } catch {
    throw new PdfExportError(
      'BUILD_FAILED',
      'PDF gabungan gagal dibuat. Coba lagi.',
    )
  }

  for (const image of images) {
    throwIfAborted(signal)
    try {
      const embedded =
        image.format === 'png'
          ? await pdfDoc.embedPng(image.bytes)
          : await pdfDoc.embedJpg(image.bytes)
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

  throwIfAborted(signal)
  let savedBytes: Uint8Array
  try {
    savedBytes = await pdfDoc.save()
  } catch {
    throw new PdfExportError(
      'BUILD_FAILED',
      'PDF gabungan gagal disimpan. Coba lagi.',
    )
  }

  return new Blob([new Uint8Array(savedBytes)], {
    type: 'application/pdf',
  })
}

async function finalizePdfBlob(
  rawBlob: Blob,
  password: string | undefined,
  expectedPageCount: number,
  lib: PdfLibModule,
  signal?: AbortSignal,
): Promise<FinalizedPdf> {
  throwIfAborted(signal)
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
  throwIfAborted(signal)

  if (password === undefined) {
    return {
      blob: new Blob([cleanedBlob], { type: 'application/pdf' }),
      encrypted: false,
    }
  }

  let encryptedBlob: Blob
  try {
    encryptedBlob = await encryptPdfBlob(cleanedBlob, password, {
      signal,
      expectedPageCount,
    })
  } catch (error) {
    if (error instanceof PdfEncryptionError) {
      if (error.code === 'CANCELLED') {
        throw new PdfExportError('CANCELLED', 'Ekspor dibatalkan.')
      }
      if (error.code === 'INVALID_PASSWORD') {
        throw new PdfExportError('INVALID_PASSWORD', error.message)
      }
      if (error.code === 'OUTPUT_TOO_LARGE') {
        throw new PdfExportError('PDF_TOO_LARGE', error.message)
      }
      throw new PdfExportError('ENCRYPTION_FAILED', error.message)
    }
    throw new PdfExportError(
      'ENCRYPTION_FAILED',
      'PDF gagal dienkripsi. Coba lagi.',
    )
  }
  return { blob: encryptedBlob, encrypted: true }
}

async function prepareOriginalImages(
  pages: readonly ScannedPage[],
  signal?: AbortSignal,
): Promise<PreparedPdfImage[]> {
  const images: PreparedPdfImage[] = []
  for (const page of pages) {
    throwIfAborted(signal)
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
    images.push({ bytes, format })
  }
  return images
}

async function prepareCompressedImages(
  pages: readonly ScannedPage[],
  round: number,
  totalTargetBytes: number,
  options: PdfExportOptions,
): Promise<PreparedPdfImage[]> {
  const budget = calculatePageBudget(totalTargetBytes, pages.length, round)
  const images: PreparedPdfImage[] = []

  for (let index = 0; index < pages.length; index += 1) {
    throwIfAborted(options.signal)
    const page = pages[index]
    if (!page) {
      throw new PdfExportError(
        'INVALID_PAGE',
        'Ada halaman yang tidak memiliki data gambar valid.',
      )
    }
    if (!(page.blob instanceof Blob) || page.blob.size <= 0) {
      throw new PdfExportError(
        'INVALID_PAGE',
        'Ada halaman yang tidak memiliki data gambar valid.',
      )
    }

    let encoded: Awaited<ReturnType<typeof encodeJpegFromBlob>>
    try {
      encoded = await encodeJpegFromBlob(page.blob, {
        targetBytes: budget,
        signal: options.signal,
      })
    } catch (error) {
      if (error instanceof CompressionError) {
        if (error.code === 'CANCELLED') {
          throw new PdfExportError('CANCELLED', 'Ekspor dibatalkan.')
        }
        throw new PdfExportError('COMPRESSION_FAILED', error.message)
      }
      throw new PdfExportError(
        'COMPRESSION_FAILED',
        'Halaman gagal dikompresi untuk ekspor PDF.',
      )
    }

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await encoded.blob.arrayBuffer())
    } catch {
      throw new PdfExportError(
        'COMPRESSION_FAILED',
        'Hasil kompresi halaman tidak dapat dibaca.',
      )
    }
    images.push({ bytes, format: 'jpeg' })
    options.onProgress?.({
      round: round + 1,
      roundCount: MAX_PDF_COMPRESSION_ROUNDS,
      completed: index + 1,
      total: pages.length,
    })
  }

  return images
}

export async function exportSessionToPdf(
  pages: readonly ScannedPage[],
  options: PdfExportOptions = {},
): Promise<PdfExportResult> {
  throwIfAborted(options.signal)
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

  const requestedPreset = options.preset ?? 'original'
  if (!['original', '200KB', '500KB', '1MB'].includes(requestedPreset)) {
    throw new PdfExportError('INVALID_PRESET', 'Preset ekspor tidak dikenal.')
  }
  const { preset, targetBytes } = resolvePreset(requestedPreset)

  if (options.password !== undefined) {
    const passwordValidation = validatePdfPassword(options.password)
    if (!passwordValidation.ok) {
      throw new PdfExportError(
        'INVALID_PASSWORD',
        passwordValidation.message ?? 'Password PDF tidak valid.',
      )
    }
  }

  const lib = await loadPdfLib()
  throwIfAborted(options.signal)

  if (targetBytes === null) {
    const images = await prepareOriginalImages(pages, options.signal)
    throwIfAborted(options.signal)
    const rawBlob = await assemblePdfFromImages(images, lib, options.signal)
    const finalized = await finalizePdfBlob(
      rawBlob,
      options.password,
      pages.length,
      lib,
      options.signal,
    )
    return {
      blob: finalized.blob,
      preset,
      targetBytes: null,
      targetMet: true,
      encrypted: finalized.encrypted,
      pageCount: pages.length,
    }
  }

  let best: FinalizedPdf | null = null
  for (let round = 0; round < MAX_PDF_COMPRESSION_ROUNDS; round += 1) {
    throwIfAborted(options.signal)
    const images = await prepareCompressedImages(
      pages,
      round,
      targetBytes,
      options,
    )
    throwIfAborted(options.signal)
    const rawBlob = await assemblePdfFromImages(images, lib, options.signal)
    const finalized = await finalizePdfBlob(
      rawBlob,
      options.password,
      pages.length,
      lib,
      options.signal,
    )
    if (!best || finalized.blob.size < best.blob.size) {
      best = finalized
    }
    if (finalized.blob.size <= targetBytes) {
      return {
        blob: finalized.blob,
        preset,
        targetBytes,
        targetMet: true,
        encrypted: finalized.encrypted,
        pageCount: pages.length,
      }
    }
  }

  if (!best) {
    throw new PdfExportError(
      'COMPRESSION_FAILED',
      'PDF gagal dikompresi. Coba lagi.',
    )
  }
  return {
    blob: best.blob,
    preset,
    targetBytes,
    targetMet: best.blob.size <= targetBytes,
    encrypted: best.encrypted,
    pageCount: pages.length,
  }
}

export async function buildPdfFromPages(
  pages: readonly ScannedPage[],
): Promise<Blob> {
  const result = await exportSessionToPdf(pages, { preset: 'original' })
  return result.blob
}
