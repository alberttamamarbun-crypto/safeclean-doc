import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  detectImageType,
  validateImageBlob,
  type ValidatedImageInfo,
} from './imageValidation.ts'
import { inspectImageMetadata } from './imageMetadata.ts'
import {
  WATERMARK_COLOR_HEX,
  WatermarkError,
  computeWatermarkPlacements,
  validateWatermarkConfig,
  type WatermarkConfig,
  type WatermarkPlacement,
} from './watermark.ts'

export type DocumentWatermarkErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_CONFIG'
  | 'EMPTY_TEXT'
  | 'DECODE_FAILED'
  | 'DIMENSION_TOO_LARGE'
  | 'ENCODE_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'OUTPUT_INVALID'
  | 'OUTPUT_METADATA_UNSAFE'
  | 'PROCESSING_FAILED'

export class DocumentWatermarkError extends Error {
  readonly code: DocumentWatermarkErrorCode

  constructor(code: DocumentWatermarkErrorCode, message: string) {
    super(message)
    this.name = 'DocumentWatermarkError'
    this.code = code
  }
}

export interface ApplyWatermarkOptions {
  sourceWasRedacted: boolean
}

export interface DocumentWatermarkResult {
  blob: Blob
  info: ValidatedImageInfo
}

const FORMAT_TO_MIME = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
} as const

const JPEG_QUALITY = 0.92

function validateBlobBasics(blob: Blob): void {
  if (!(blob instanceof Blob)) {
    throw new DocumentWatermarkError(
      'INVALID_INPUT',
      'File gambar tidak valid.',
    )
  }
  if (blob.size <= 0) {
    throw new DocumentWatermarkError(
      'INVALID_INPUT',
      'File kosong atau tidak dapat dibaca.',
    )
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new DocumentWatermarkError(
      'INVALID_INPUT',
      `Ukuran file melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`,
    )
  }
}

async function resolveDeclaredMime(blob: Blob): Promise<string> {
  const declared = blob.type.split(';')[0]?.trim().toLowerCase() ?? ''
  if (declared) return declared

  try {
    const header = new Uint8Array(await blob.slice(0, 512).arrayBuffer())
    const format = detectImageType(header)
    if (format) return FORMAT_TO_MIME[format]
  } catch {
    return ''
  }
  return ''
}

function mapConfigError(error: unknown): DocumentWatermarkError {
  if (error instanceof WatermarkError) {
    return new DocumentWatermarkError(
      error.code === 'EMPTY_TEXT' ? 'EMPTY_TEXT' : 'INVALID_CONFIG',
      error.message,
    )
  }
  return new DocumentWatermarkError(
    'INVALID_CONFIG',
    'Konfigurasi watermark tidak valid.',
  )
}

function assertDecodedDimensions(image: HTMLImageElement): {
  width: number
  height: number
} {
  const width = image.naturalWidth
  const height = image.naturalHeight

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new DocumentWatermarkError(
      'DECODE_FAILED',
      'Dimensi gambar hasil decode tidak valid.',
    )
  }
  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new DocumentWatermarkError(
      'DIMENSION_TOO_LARGE',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new DocumentWatermarkError(
      'DIMENSION_TOO_LARGE',
      'Total piksel gambar melebihi batas aman.',
    )
  }
  return { width, height }
}

export function renderWatermarkLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  input: WatermarkConfig | Partial<WatermarkConfig> | null | undefined,
): WatermarkPlacement[] {
  const config = validateWatermarkConfig(input, { requireText: true })
  const placements = computeWatermarkPlacements(width, height, config)

  ctx.save()
  ctx.fillStyle = WATERMARK_COLOR_HEX[config.color]
  ctx.globalAlpha = config.opacity
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  for (const placement of placements) {
    ctx.save()
    ctx.font = `600 ${placement.fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`
    ctx.translate(placement.x, placement.y)
    ctx.rotate((placement.rotationDeg * Math.PI) / 180)
    ctx.fillText(config.text, 0, 0, placement.maxWidth)
    ctx.restore()
  }

  ctx.restore()
  return placements
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  mime: 'image/png' | 'image/jpeg',
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const fail = (): void => {
      reject(
        new DocumentWatermarkError(
          'ENCODE_FAILED',
          'Gambar hasil watermark tidak dapat disimpan. Coba lagi.',
        ),
      )
    }

    try {
      const callback: BlobCallback = (blob) => {
        if (!blob || blob.size <= 0) {
          fail()
          return
        }
        resolve(blob)
      }
      if (mime === 'image/jpeg') {
        canvas.toBlob(callback, mime, JPEG_QUALITY)
      } else {
        canvas.toBlob(callback, mime)
      }
    } catch {
      fail()
    }
  })
}

async function assertOutputMetadataSafe(blob: Blob): Promise<void> {
  let entries: Awaited<ReturnType<typeof inspectImageMetadata>>
  try {
    entries = await inspectImageMetadata(blob)
  } catch {
    throw new DocumentWatermarkError(
      'OUTPUT_METADATA_UNSAFE',
      'Verifikasi metadata hasil watermark tidak dapat diselesaikan. Coba lagi.',
    )
  }

  if (entries.some((entry) => entry.sensitive)) {
    throw new DocumentWatermarkError(
      'OUTPUT_METADATA_UNSAFE',
      'Verifikasi gagal: metadata sensitif masih terdeteksi pada gambar hasil watermark.',
    )
  }
}

export async function applyWatermarkToBlob(
  sourceBlob: Blob,
  configInput: WatermarkConfig | Partial<WatermarkConfig> | null | undefined,
  options: ApplyWatermarkOptions,
): Promise<DocumentWatermarkResult> {
  validateBlobBasics(sourceBlob)

  let config: WatermarkConfig
  try {
    config = validateWatermarkConfig(configInput, { requireText: true })
  } catch (error) {
    throw mapConfigError(error)
  }

  const declaredMime = await resolveDeclaredMime(sourceBlob)
  const inputValidation = await validateImageBlob(sourceBlob, declaredMime)
  if (!inputValidation.ok) {
    throw new DocumentWatermarkError('INVALID_INPUT', inputValidation.message)
  }

  let objectUrl: string | null = null
  let image: HTMLImageElement | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    try {
      objectUrl = URL.createObjectURL(sourceBlob)
    } catch {
      throw new DocumentWatermarkError(
        'DECODE_FAILED',
        'Gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
      )
    }

    image = new Image()
    image.decoding = 'async'
    image.src = objectUrl

    try {
      await image.decode()
    } catch {
      throw new DocumentWatermarkError(
        'DECODE_FAILED',
        'Gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
      )
    }

    const { width, height } = assertDecodedDimensions(image)

    canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height

    const context = canvas.getContext('2d')
    if (!context) {
      throw new DocumentWatermarkError(
        'ENCODE_FAILED',
        'Kanvas lokal tidak tersedia untuk memproses watermark.',
      )
    }

    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    renderWatermarkLayer(context, width, height, config)

    const outputMime: 'image/png' | 'image/jpeg' = options.sourceWasRedacted
      ? 'image/png'
      : inputValidation.info.mime === 'image/jpeg'
        ? 'image/jpeg'
        : 'image/png'

    const encoded = await encodeCanvas(canvas, outputMime)
    if (encoded.size > MAX_IMAGE_BYTES) {
      throw new DocumentWatermarkError(
        'OUTPUT_TOO_LARGE',
        `Gambar hasil watermark melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB. Kurangi ukuran atau kepadatan watermark, lalu coba lagi.`,
      )
    }

    const outputValidation = await validateImageBlob(encoded, outputMime)
    if (!outputValidation.ok) {
      throw new DocumentWatermarkError(
        'OUTPUT_INVALID',
        'Gambar hasil watermark tidak valid. Coba lagi.',
      )
    }

    await assertOutputMetadataSafe(encoded)

    return {
      blob: encoded,
      info: outputValidation.info,
    }
  } catch (error) {
    if (error instanceof DocumentWatermarkError) throw error
    if (error instanceof WatermarkError) throw mapConfigError(error)
    throw new DocumentWatermarkError(
      'PROCESSING_FAILED',
      'Gambar tidak dapat diproses untuk watermark. Coba lagi.',
    )
  } finally {
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
    if (image) image.removeAttribute('src')
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}
