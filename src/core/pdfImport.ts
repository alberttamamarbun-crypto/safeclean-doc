import {
  inspectPdfMetadata,
  validatePdfBlob,
  PdfMetadataError,
  type PdfMetadataErrorCode,
} from './pdfMetadata.ts'
import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  validateImageBlob,
} from './imageValidation.ts'
import {
  MAX_SESSION_PAGES,
  MAX_SESSION_TOTAL_BYTES,
  getSessionTotalBytes,
  type DocumentSession,
  type ScannedPage,
} from './session.ts'

export const PDF_IMPORT_RENDER_MAX_EDGE = 2000

export type PdfImportErrorCode =
  | PdfMetadataErrorCode
  | 'TOO_MANY_PAGES'
  | 'SESSION_TOO_LARGE'
  | 'CANCELLED'
  | 'INVALID_DOCUMENT'
  | 'PAGE_RENDER_FAILED'
  | 'PAGE_TOO_LARGE'

export class PdfImportError extends Error {
  readonly code: PdfImportErrorCode

  constructor(code: PdfImportErrorCode, message: string) {
    super(message)
    this.name = 'PdfImportError'
    this.code = code
  }
}

export interface PdfImportOptions {
  session: DocumentSession
  fileName?: string
  signal?: AbortSignal
  onProgress?: (completed: number, total: number) => void
}

type PdfJsModule = typeof import('pdfjs-dist')
type PdfDocumentProxy = Awaited<
  ReturnType<PdfJsModule['getDocument']>['promise']
>
type PdfPageProxy = Awaited<ReturnType<PdfDocumentProxy['getPage']>>
type PdfLoadingTask = ReturnType<PdfJsModule['getDocument']>
type PdfRenderTask = ReturnType<PdfPageProxy['render']>

function mapMetadataError(error: unknown): PdfImportError {
  if (error instanceof PdfMetadataError) {
    return new PdfImportError(error.code, error.message)
  }
  return new PdfImportError(
    'CORRUPT_PDF',
    'PDF rusak atau tidak dapat dibaca.',
  )
}

function mapRuntimeError(error: unknown): PdfImportError {
  if (error instanceof PdfImportError) return error
  if (error instanceof PdfMetadataError) return mapMetadataError(error)

  const name = error instanceof Error ? error.name : ''
  if (name === 'PasswordException') {
    return new PdfImportError(
      'ENCRYPTED_PDF',
      'PDF terenkripsi tidak didukung untuk impor.',
    )
  }
  if (name === 'InvalidPDFException' || name === 'FormatError') {
    return new PdfImportError(
      'CORRUPT_PDF',
      'PDF rusak atau tidak dapat dibaca.',
    )
  }
  return new PdfImportError(
    'PAGE_RENDER_FAILED',
    'Halaman PDF gagal dirender. Coba lagi dengan file lain.',
  )
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new PdfImportError('CANCELLED', 'Impor PDF dibatalkan.')
  }
}

export function calculatePdfRenderDimensions(
  width: number,
  height: number,
  maxEdge = PDF_IMPORT_RENDER_MAX_EDGE,
): { width: number; height: number; scale: number } {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(maxEdge) ||
    maxEdge <= 0
  ) {
    throw new PdfImportError(
      'INVALID_DOCUMENT',
      'Dimensi halaman PDF tidak valid.',
    )
  }

  const scale = maxEdge / Math.max(width, height)
  const targetWidth = Math.max(1, Math.floor(width * scale))
  const targetHeight = Math.max(1, Math.floor(height * scale))

  if (
    targetWidth > MAX_IMAGE_EDGE ||
    targetHeight > MAX_IMAGE_EDGE ||
    targetWidth * targetHeight > MAX_IMAGE_PIXELS
  ) {
    throw new PdfImportError(
      'INVALID_DOCUMENT',
      'Dimensi hasil render PDF melebihi batas aman.',
    )
  }

  return { width: targetWidth, height: targetHeight, scale }
}

export function assertPdfPageCountAllowed(
  pageCount: number,
  session: DocumentSession,
): void {
  const remaining = MAX_SESSION_PAGES - session.pages.length
  if (!Number.isInteger(pageCount) || pageCount <= 0) {
    throw new PdfImportError('INVALID_DOCUMENT', 'PDF tidak memiliki halaman.')
  }
  if (pageCount > remaining) {
    throw new PdfImportError(
      'TOO_MANY_PAGES',
      `PDF memiliki ${pageCount} halaman, melebihi sisa slot sesi (${Math.max(0, remaining)} dari ${MAX_SESSION_PAGES}).`,
    )
  }
}

export function assertPdfByteBudget(
  existingBytes: number,
  renderedBytes: number,
): void {
  if (
    !Number.isFinite(existingBytes) ||
    !Number.isFinite(renderedBytes) ||
    existingBytes < 0 ||
    renderedBytes < 0
  ) {
    throw new PdfImportError(
      'INVALID_DOCUMENT',
      'Ukuran halaman PDF tidak valid.',
    )
  }
  if (existingBytes + renderedBytes > MAX_SESSION_TOTAL_BYTES) {
    throw new PdfImportError(
      'SESSION_TOO_LARGE',
      `Total ukuran sesi melebihi batas ${Math.round(MAX_SESSION_TOTAL_BYTES / 1024 / 1024)} MB.`,
    )
  }
}

async function loadPdfRuntime(): Promise<PdfJsModule> {
  let pdfjs: PdfJsModule
  let workerUrl: string
  try {
    const [pdfjsModule, workerModule] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?worker&url'),
    ])
    pdfjs = pdfjsModule
    workerUrl = (workerModule as { default?: unknown }).default as string
  } catch {
    throw new PdfImportError(
      'LOAD_FAILED',
      'Pustaka PDF lokal tidak dapat dimuat. Coba muat ulang halaman.',
    )
  }

  if (typeof workerUrl !== 'string' || workerUrl.length === 0) {
    throw new PdfImportError(
      'LOAD_FAILED',
      'Worker PDF lokal tidak tersedia untuk impor.',
    )
  }

  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  return pdfjs
}

function encodeCanvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const fail = (): void => {
      reject(
        new PdfImportError(
          'PAGE_RENDER_FAILED',
          'Halaman PDF gagal diubah menjadi gambar PNG.',
        ),
      )
    }
    try {
      canvas.toBlob((blob) => {
        if (!blob || blob.size <= 0) {
          fail()
          return
        }
        resolve(blob)
      }, 'image/png')
    } catch {
      fail()
    }
  })
}

function createPageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `page-${crypto.randomUUID()}`
  }
  return `page-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export async function importPdfToPages(
  input: Blob,
  options: PdfImportOptions,
): Promise<ScannedPage[]> {
  try {
    await validatePdfBlob(input)
  } catch (error) {
    throw mapMetadataError(error)
  }

  throwIfCancelled(options.signal)

  try {
    await inspectPdfMetadata(input)
  } catch (error) {
    throw mapMetadataError(error)
  }

  throwIfCancelled(options.signal)

  if (options.session.pages.length >= MAX_SESSION_PAGES) {
    throw new PdfImportError(
      'TOO_MANY_PAGES',
      `Sesi sudah berisi ${MAX_SESSION_PAGES} halaman. Hapus halaman lain sebelum impor PDF.`,
    )
  }

  const existingBytes = getSessionTotalBytes(options.session)
  if (existingBytes >= MAX_SESSION_TOTAL_BYTES) {
    throw new PdfImportError(
      'SESSION_TOO_LARGE',
      `Total ukuran sesi sudah mencapai batas ${Math.round(MAX_SESSION_TOTAL_BYTES / 1024 / 1024)} MB.`,
    )
  }

  const pdfjs = await loadPdfRuntime()
  const pages: ScannedPage[] = []
  const fileName = options.fileName?.trim() || 'dokumen.pdf'

  let pdfBytes: Uint8Array | null = null
  let loadingTask: PdfLoadingTask | null = null
  let pdfDoc: PdfDocumentProxy | null = null
  let pageProxy: PdfPageProxy | null = null
  let renderTask: PdfRenderTask | null = null
  let canvas: HTMLCanvasElement | null = null
  let renderedBytes = 0

  const onAbort = (): void => {
    if (renderTask) {
      try {
        renderTask.cancel()
      } catch {
        renderTask = null
      }
    }
    if (loadingTask) {
      void loadingTask.destroy().catch(() => undefined)
    }
  }

  options.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const buffer = await input.arrayBuffer()
    throwIfCancelled(options.signal)
    pdfBytes = new Uint8Array(buffer)

    loadingTask = pdfjs.getDocument({
      data: pdfBytes,
      isEvalSupported: false,
      enableXfa: false,
      useSystemFonts: false,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
    } as unknown as Parameters<PdfJsModule['getDocument']>[0])
    pdfDoc = await loadingTask.promise
    throwIfCancelled(options.signal)

    assertPdfPageCountAllowed(pdfDoc.numPages, options.session)

    for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber += 1) {
      throwIfCancelled(options.signal)

      pageProxy = await pdfDoc.getPage(pageNumber)
      throwIfCancelled(options.signal)

      const baseViewport = pageProxy.getViewport({ scale: 1 })
      const dimensions = calculatePdfRenderDimensions(
        baseViewport.width,
        baseViewport.height,
      )
      const viewport = pageProxy.getViewport({ scale: dimensions.scale })

      canvas = document.createElement('canvas')
      canvas.width = dimensions.width
      canvas.height = dimensions.height

      renderTask = pageProxy.render({
        canvas,
        viewport,
        background: '#ffffff',
      })
      await renderTask.promise
      renderTask = null
      throwIfCancelled(options.signal)

      const pngBlob = await encodeCanvasPng(canvas)
      throwIfCancelled(options.signal)

      const validation = await validateImageBlob(pngBlob, 'image/png')
      if (!validation.ok) {
        throw new PdfImportError(
          validation.code === 'FILE_TOO_LARGE'
            ? 'PAGE_TOO_LARGE'
            : 'PAGE_RENDER_FAILED',
          validation.message,
        )
      }

      renderedBytes += pngBlob.size
      assertPdfByteBudget(existingBytes, renderedBytes)

      pages.push({
        id: createPageId(),
        sourceType: 'pdf',
        originalMeta: {
          name: fileName,
          page: String(pageNumber),
        },
        blob: pngBlob,
        width: validation.info.width,
        height: validation.info.height,
        rotation: 0,
        filter: 'original',
        redactions: [],
        watermarkApplied: false,
      })

      options.onProgress?.(pageNumber, pdfDoc.numPages)

      pageProxy.cleanup()
      pageProxy = null
      canvas.width = 0
      canvas.height = 0
      canvas = null
    }

    throwIfCancelled(options.signal)
    return pages
  } catch (error) {
    if (options.signal?.aborted) {
      throw new PdfImportError('CANCELLED', 'Impor PDF dibatalkan.')
    }
    throw mapRuntimeError(error)
  } finally {
    options.signal?.removeEventListener('abort', onAbort)

    if (renderTask) {
      try {
        renderTask.cancel()
      } catch {
        // Abaikan kegagalan pembatalan render saat pembersihan.
      }
      renderTask = null
    }
    if (pageProxy) {
      try {
        pageProxy.cleanup()
      } catch {
        // Abaikan kegagalan cleanup halaman.
      }
      pageProxy = null
    }
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
      canvas = null
    }
    if (pdfDoc) {
      try {
        await pdfDoc.cleanup()
      } catch {
        // Abaikan kegagalan cleanup dokumen.
      }
      pdfDoc = null
    }
    if (loadingTask) {
      try {
        await loadingTask.destroy()
      } catch {
        // Abaikan kegagalan destroy loading task.
      }
      loadingTask = null
    }
    pdfBytes = null
  }
}
