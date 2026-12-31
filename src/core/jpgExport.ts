import {
  CompressionError,
  encodeJpegFromBlob,
  EXPORT_PRESET_LABELS,
  getPresetTargetBytes,
} from './compression.ts'
import { sanitizeExportFilename } from './exportFilename.ts'
import { MAX_IMAGE_BYTES } from './imageValidation.ts'
import { inspectImageMetadata } from './imageMetadata.ts'
import type { ExportPreset, ScannedPage } from './session.ts'

export type JpgExportErrorCode =
  | 'CANCELLED'
  | 'INVALID_PAGE'
  | 'INVALID_PRESET'
  | 'COMPRESSION_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'METADATA_UNSAFE'
  | 'VERIFY_FAILED'

export class JpgExportError extends Error {
  readonly code: JpgExportErrorCode

  constructor(code: JpgExportErrorCode, message: string) {
    super(message)
    this.name = 'JpgExportError'
    this.code = code
  }
}

export interface JpgExportOptions {
  preset?: ExportPreset
  filenameBase?: string
  signal?: AbortSignal
  now?: Date
}

export interface JpgExportResult {
  blob: Blob
  filename: string
  width: number
  height: number
  preset: ExportPreset
  targetBytes: number | null
  targetMet: boolean
  pageCount: 1
}

function getDefaultFilenameBase(page: ScannedPage): string {
  const rawName = page.originalMeta?.name ?? ''
  return rawName.replace(/\.(pdf|png|jpe?g|webp)$/i, '')
}

export async function verifyCleanJpgMetadata(blob: Blob): Promise<void> {
  let entries: Awaited<ReturnType<typeof inspectImageMetadata>>
  try {
    entries = await inspectImageMetadata(blob)
  } catch {
    throw new JpgExportError(
      'VERIFY_FAILED',
      'Metadata JPEG hasil ekspor tidak dapat diverifikasi.',
    )
  }
  if (entries.some((entry) => entry.sensitive)) {
    throw new JpgExportError(
      'METADATA_UNSAFE',
      'Verifikasi gagal: metadata sensitif masih terdeteksi pada JPEG.',
    )
  }
}

export async function exportPageToJpg(
  page: ScannedPage,
  options: JpgExportOptions = {},
): Promise<JpgExportResult> {
  if (
    !page ||
    !(page.blob instanceof Blob) ||
    page.blob.size <= 0 ||
    !Number.isFinite(page.blob.size)
  ) {
    throw new JpgExportError(
      'INVALID_PAGE',
      'Halaman terpilih tidak memiliki gambar yang valid untuk diekspor.',
    )
  }
  if (page.blob.size > MAX_IMAGE_BYTES) {
    throw new JpgExportError(
      'INVALID_PAGE',
      'Ukuran gambar halaman melebihi batas aman ekspor JPG.',
    )
  }

  const preset = options.preset ?? 'original'
  if (!(preset in EXPORT_PRESET_LABELS)) {
    throw new JpgExportError('INVALID_PRESET', 'Preset ekspor tidak dikenal.')
  }

  let targetBytes: number | null
  try {
    targetBytes = getPresetTargetBytes(preset)
  } catch {
    throw new JpgExportError('INVALID_PRESET', 'Preset ekspor tidak dikenal.')
  }

  let encoded: Awaited<ReturnType<typeof encodeJpegFromBlob>>
  try {
    encoded = await encodeJpegFromBlob(page.blob, {
      targetBytes: targetBytes ?? undefined,
      signal: options.signal,
    })
  } catch (error) {
    if (error instanceof CompressionError) {
      if (error.code === 'CANCELLED') {
        throw new JpgExportError('CANCELLED', 'Ekspor dibatalkan.')
      }
      if (error.code === 'OUTPUT_TOO_LARGE') {
        throw new JpgExportError('OUTPUT_TOO_LARGE', error.message)
      }
      throw new JpgExportError('COMPRESSION_FAILED', error.message)
    }
    throw new JpgExportError(
      'COMPRESSION_FAILED',
      'Gambar halaman gagal diproses menjadi JPG.',
    )
  }

  if (encoded.blob.size > MAX_IMAGE_BYTES) {
    throw new JpgExportError(
      'OUTPUT_TOO_LARGE',
      'Ukuran JPG hasil ekspor melebihi batas aman.',
    )
  }

  await verifyCleanJpgMetadata(encoded.blob)

  const filename = sanitizeExportFilename(
    options.filenameBase ?? getDefaultFilenameBase(page),
    'jpg',
    options.now,
  )

  return {
    blob: encoded.blob,
    filename,
    width: encoded.width,
    height: encoded.height,
    preset,
    targetBytes,
    targetMet: encoded.targetMet,
    pageCount: 1,
  }
}
