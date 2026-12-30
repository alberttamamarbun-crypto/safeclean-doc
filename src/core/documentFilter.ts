import {
  DOCUMENT_FILTERS,
  applyFilterToImageData,
  type DocumentFilter,
} from './imageFilters.ts'
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  validateImageBlob,
  type ValidatedImageInfo,
} from './imageValidation.ts'

export type DocumentFilterErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_FILTER'
  | 'DECODE_FAILED'
  | 'DIMENSION_TOO_LARGE'
  | 'PROCESSING_FAILED'
  | 'ENCODE_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'OUTPUT_INVALID'

export class DocumentFilterError extends Error {
  readonly code: DocumentFilterErrorCode

  constructor(code: DocumentFilterErrorCode, message: string) {
    super(message)
    this.name = 'DocumentFilterError'
    this.code = code
  }
}

export interface FilteredDocument {
  blob: Blob
  info: ValidatedImageInfo
  filter: DocumentFilter
}

const JPEG_QUALITIES = [0.92, 0.8] as const

async function validateInput(blob: Blob): Promise<ValidatedImageInfo> {
  const result = await validateImageBlob(blob, blob.type)
  if (!result.ok) {
    throw new DocumentFilterError('INVALID_INPUT', result.message)
  }
  return result.info
}

async function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement> {
  let objectUrl: string
  try {
    objectUrl = URL.createObjectURL(blob)
  } catch {
    throw new DocumentFilterError(
      'DECODE_FAILED',
      'Gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
    )
  }

  const image = new Image()
  image.decoding = 'async'
  image.src = objectUrl

  try {
    await image.decode()
    return image
  } catch {
    image.removeAttribute('src')
    throw new DocumentFilterError(
      'DECODE_FAILED',
      'Gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
    )
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function assertDecodedDimensions(image: HTMLImageElement): void {
  const width = image.naturalWidth
  const height = image.naturalHeight

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new DocumentFilterError(
      'DECODE_FAILED',
      'Dimensi gambar hasil decode tidak valid.',
    )
  }

  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new DocumentFilterError(
      'DIMENSION_TOO_LARGE',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }

  if (width * height > MAX_IMAGE_PIXELS) {
    throw new DocumentFilterError(
      'DIMENSION_TOO_LARGE',
      'Total piksel gambar melebihi batas aman.',
    )
  }
}

function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob)
          } else {
            reject(
              new DocumentFilterError(
                'ENCODE_FAILED',
                'Hasil filter gagal dikodekan menjadi JPEG.',
              ),
            )
          }
        },
        'image/jpeg',
        quality,
      )
    } catch {
      reject(
        new DocumentFilterError(
          'ENCODE_FAILED',
          'Hasil filter gagal dikodekan menjadi JPEG.',
        ),
      )
    }
  })
}

async function encodeJpegWithinLimit(canvas: HTMLCanvasElement): Promise<Blob> {
  let oversized = false

  for (const quality of JPEG_QUALITIES) {
    const blob = await canvasToJpegBlob(canvas, quality)
    if (blob.size <= 0) {
      throw new DocumentFilterError(
        'ENCODE_FAILED',
        'Hasil filter gagal dikodekan menjadi JPEG.',
      )
    }
    if (blob.size <= MAX_IMAGE_BYTES) {
      return blob
    }
    oversized = true
  }

  if (oversized) {
    throw new DocumentFilterError(
      'OUTPUT_TOO_LARGE',
      `Hasil filter melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`,
    )
  }

  throw new DocumentFilterError(
    'ENCODE_FAILED',
    'Hasil filter gagal dikodekan menjadi JPEG.',
  )
}

export async function applyDocumentFilter(
  blob: Blob,
  filter: DocumentFilter,
): Promise<FilteredDocument> {
  if (!(DOCUMENT_FILTERS as readonly string[]).includes(filter)) {
    throw new DocumentFilterError('INVALID_FILTER', 'Filter dokumen tidak dikenal.')
  }

  const inputInfo = await validateInput(blob)

  let image: HTMLImageElement | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    image = await decodeBlobToImage(blob)
    assertDecodedDimensions(image)

    if (filter === 'original') {
      return { blob, info: inputInfo, filter }
    }

    canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight

    const context = canvas.getContext('2d')
    if (!context) {
      throw new DocumentFilterError(
        'PROCESSING_FAILED',
        'Kanvas pemroses tidak tersedia di browser ini.',
      )
    }

    context.drawImage(image, 0, 0, canvas.width, canvas.height)

    let imageData: ImageData
    try {
      imageData = context.getImageData(0, 0, canvas.width, canvas.height)
    } catch {
      throw new DocumentFilterError(
        'PROCESSING_FAILED',
        'Piksel gambar gagal dibaca untuk diterapkan filter.',
      )
    }

    const filtered = applyFilterToImageData(
      imageData.data,
      canvas.width,
      canvas.height,
      filter,
    )
    imageData.data.set(filtered)
    context.putImageData(imageData, 0, 0)

    const encoded = await encodeJpegWithinLimit(canvas)
    const validation = await validateImageBlob(encoded, 'image/jpeg')
    if (!validation.ok) {
      throw new DocumentFilterError('OUTPUT_INVALID', validation.message)
    }

    return { blob: encoded, info: validation.info, filter }
  } finally {
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
    if (image) {
      image.removeAttribute('src')
    }
  }
}
