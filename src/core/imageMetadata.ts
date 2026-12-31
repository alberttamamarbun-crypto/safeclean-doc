import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  validateImageBlob,
  type ValidatedImageInfo,
} from './imageValidation.ts'
import {
  buildMetadataComparison,
  flattenMetadataRecord,
  type MetadataComparison,
  type MetadataEntry,
} from './metadataSummary.ts'

export type ImageMetadataErrorCode =
  | 'INVALID_INPUT'
  | 'PARSE_FAILED'
  | 'DECODE_FAILED'
  | 'DIMENSION_TOO_LARGE'
  | 'PROCESSING_FAILED'
  | 'ENCODE_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'OUTPUT_INVALID'

export class ImageMetadataError extends Error {
  readonly code: ImageMetadataErrorCode

  constructor(code: ImageMetadataErrorCode, message: string) {
    super(message)
    this.name = 'ImageMetadataError'
    this.code = code
  }
}

const JPEG_QUALITIES = [0.92, 0.8] as const

function validateBlobSize(blob: Blob): void {
  if (blob.size <= 0) {
    throw new ImageMetadataError(
      'INVALID_INPUT',
      'File kosong atau tidak dapat dibaca.',
    )
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new ImageMetadataError(
      'INVALID_INPUT',
      `Ukuran file melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`,
    )
  }
}

export async function inspectImageMetadata(blob: Blob): Promise<MetadataEntry[]> {
  validateBlobSize(blob)

  let exifr: typeof import('exifr')
  try {
    exifr = await import('exifr')
  } catch {
    throw new ImageMetadataError(
      'PARSE_FAILED',
      'Pemeriksa metadata lokal tidak dapat dimuat. Coba muat ulang halaman.',
    )
  }

  let raw: unknown
  try {
    const buffer = await blob.arrayBuffer()
    raw = await exifr.parse(buffer, {
      tiff: true,
      ifd0: {},
      exif: true,
      gps: true,
      xmp: true,
      iptc: true,
      jfif: true,
      ihdr: true,
      sanitize: true,
      mergeOutput: false,
    })
  } catch {
    throw new ImageMetadataError(
      'PARSE_FAILED',
      'Metadata gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
    )
  }

  return flattenMetadataRecord(raw)
}

export async function compareImageMetadata(
  beforeBlob: Blob,
  afterBlob: Blob,
): Promise<MetadataComparison> {
  const before = await inspectImageMetadata(beforeBlob)
  const after = await inspectImageMetadata(afterBlob)
  return buildMetadataComparison('image', before, after)
}

async function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement> {
  let objectUrl: string
  try {
    objectUrl = URL.createObjectURL(blob)
  } catch {
    throw new ImageMetadataError(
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
    throw new ImageMetadataError(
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
    throw new ImageMetadataError(
      'DECODE_FAILED',
      'Dimensi gambar hasil decode tidak valid.',
    )
  }

  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new ImageMetadataError(
      'DIMENSION_TOO_LARGE',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }

  if (width * height > MAX_IMAGE_PIXELS) {
    throw new ImageMetadataError(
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
              new ImageMetadataError(
                'ENCODE_FAILED',
                'Hasil pembersihan metadata gagal dikodekan menjadi JPEG.',
              ),
            )
          }
        },
        'image/jpeg',
        quality,
      )
    } catch {
      reject(
        new ImageMetadataError(
          'ENCODE_FAILED',
          'Hasil pembersihan metadata gagal dikodekan menjadi JPEG.',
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
      throw new ImageMetadataError(
        'ENCODE_FAILED',
        'Hasil pembersihan metadata gagal dikodekan menjadi JPEG.',
      )
    }
    if (blob.size <= MAX_IMAGE_BYTES) {
      return blob
    }
    oversized = true
  }

  if (oversized) {
    throw new ImageMetadataError(
      'OUTPUT_TOO_LARGE',
      `Hasil pembersihan metadata melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`,
    )
  }

  throw new ImageMetadataError(
    'ENCODE_FAILED',
    'Hasil pembersihan metadata gagal dikodekan menjadi JPEG.',
  )
}

export async function stripImageMetadata(
  blob: Blob,
): Promise<{ blob: Blob; info: ValidatedImageInfo }> {
  const validation = await validateImageBlob(blob, blob.type)
  if (!validation.ok) {
    throw new ImageMetadataError('INVALID_INPUT', validation.message)
  }

  let image: HTMLImageElement | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    image = await decodeBlobToImage(blob)
    assertDecodedDimensions(image)

    canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight

    const context = canvas.getContext('2d')
    if (!context) {
      throw new ImageMetadataError(
        'PROCESSING_FAILED',
        'Kanvas pemroses tidak tersedia di browser ini.',
      )
    }

    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)

    const encoded = await encodeJpegWithinLimit(canvas)
    const outputValidation = await validateImageBlob(encoded, 'image/jpeg')
    if (!outputValidation.ok) {
      throw new ImageMetadataError('OUTPUT_INVALID', outputValidation.message)
    }

    return { blob: encoded, info: outputValidation.info }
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
