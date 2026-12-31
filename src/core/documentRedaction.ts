import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  detectImageType,
  validateImageBlob,
  type ValidatedImageInfo,
} from './imageValidation.ts'
import {
  RedactionError,
  applyRedactionsToImageData,
  normalizeRedactionRegions,
  type RedactionRegion,
} from './redaction.ts'

export type DocumentRedactionErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_REGION'
  | 'DECODE_FAILED'
  | 'DIMENSION_TOO_LARGE'
  | 'CANVAS_UNAVAILABLE'
  | 'ENCODE_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'OUTPUT_INVALID'
  | 'PROCESSING_FAILED'

export class DocumentRedactionError extends Error {
  readonly code: DocumentRedactionErrorCode

  constructor(code: DocumentRedactionErrorCode, message: string) {
    super(message)
    this.name = 'DocumentRedactionError'
    this.code = code
  }
}

export type DocumentRedactionResult = {
  blob: Blob
  info: ValidatedImageInfo
  regions: RedactionRegion[]
}

const FORMAT_TO_MIME = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
} as const

function validateBlobBasics(blob: Blob): void {
  if (!(blob instanceof Blob)) {
    throw new DocumentRedactionError(
      'INVALID_INPUT',
      'File gambar tidak valid.',
    )
  }
  if (blob.size <= 0) {
    throw new DocumentRedactionError(
      'INVALID_INPUT',
      'File kosong atau tidak dapat dibaca.',
    )
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new DocumentRedactionError(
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

function normalizeAdapterRegions(
  regions: RedactionRegion[],
): RedactionRegion[] {
  if (!Array.isArray(regions)) {
    throw new DocumentRedactionError(
      'INVALID_REGION',
      'Daftar area sensor tidak valid.',
    )
  }

  let normalized: RedactionRegion[]
  try {
    normalized = normalizeRedactionRegions(regions)
  } catch (error) {
    if (error instanceof RedactionError) {
      throw new DocumentRedactionError('INVALID_REGION', error.message)
    }
    throw new DocumentRedactionError(
      'INVALID_REGION',
      'Daftar area sensor tidak valid.',
    )
  }

  if (normalized.length === 0) {
    throw new DocumentRedactionError(
      'INVALID_REGION',
      'Tandai minimal satu area sensitif sebelum menerapkan sensor.',
    )
  }
  return normalized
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
    throw new DocumentRedactionError(
      'DECODE_FAILED',
      'Dimensi gambar hasil decode tidak valid.',
    )
  }
  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new DocumentRedactionError(
      'DIMENSION_TOO_LARGE',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new DocumentRedactionError(
      'DIMENSION_TOO_LARGE',
      'Total piksel gambar melebihi batas aman.',
    )
  }
  return { width, height }
}

function encodeCanvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const fail = (): void => {
      reject(
        new DocumentRedactionError(
          'ENCODE_FAILED',
          'Gambar hasil sensor tidak dapat disimpan. Coba lagi.',
        ),
      )
    }

    try {
      canvas.toBlob((blob) => {
        if (!blob) {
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

export async function applyRedactionsToBlob(
  sourceBlob: Blob,
  regions: RedactionRegion[],
): Promise<DocumentRedactionResult> {
  validateBlobBasics(sourceBlob)
  const normalizedRegions = normalizeAdapterRegions(regions)

  const declaredMime = await resolveDeclaredMime(sourceBlob)
  const inputValidation = await validateImageBlob(sourceBlob, declaredMime)
  if (!inputValidation.ok) {
    throw new DocumentRedactionError('INVALID_INPUT', inputValidation.message)
  }

  let objectUrl: string | null = null
  let image: HTMLImageElement | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    try {
      objectUrl = URL.createObjectURL(sourceBlob)
    } catch {
      throw new DocumentRedactionError(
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
      throw new DocumentRedactionError(
        'DECODE_FAILED',
        'Gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
      )
    }

    const { width, height } = assertDecodedDimensions(image)

    canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height

    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) {
      throw new DocumentRedactionError(
        'CANVAS_UNAVAILABLE',
        'Kanvas lokal tidak tersedia untuk memproses gambar.',
      )
    }

    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)

    {
      const imageData = context.getImageData(0, 0, width, height)
      let redactedPixels: Uint8ClampedArray | null =
        applyRedactionsToImageData(
          imageData.data,
          width,
          height,
          normalizedRegions,
        )
      imageData.data.set(redactedPixels)
      redactedPixels = null
      context.putImageData(imageData, 0, 0)
    }

    const encoded = await encodeCanvasToPng(canvas)
    if (encoded.size > MAX_IMAGE_BYTES) {
      throw new DocumentRedactionError(
        'OUTPUT_TOO_LARGE',
        `Gambar hasil sensor melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB. Kurangi jumlah atau ukuran area sensor, lalu coba lagi.`,
      )
    }

    const outputValidation = await validateImageBlob(encoded, 'image/png')
    if (!outputValidation.ok) {
      throw new DocumentRedactionError(
        'OUTPUT_INVALID',
        'Gambar hasil sensor tidak valid. Coba lagi.',
      )
    }

    return {
      blob: encoded,
      info: outputValidation.info,
      regions: normalizedRegions.map((region) => ({ ...region })),
    }
  } catch (error) {
    if (error instanceof DocumentRedactionError) throw error
    if (error instanceof RedactionError) {
      throw new DocumentRedactionError(
        error.code === 'INVALID_REGION' || error.code === 'TOO_MANY_REGIONS'
          ? 'INVALID_REGION'
          : 'PROCESSING_FAILED',
        error.message,
      )
    }
    throw new DocumentRedactionError(
      'PROCESSING_FAILED',
      'Gambar tidak dapat diproses untuk sensor. Coba lagi.',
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
