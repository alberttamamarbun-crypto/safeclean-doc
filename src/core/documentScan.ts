import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  validateImageBlob,
  type ValidatedImageInfo,
} from './imageValidation.ts'
import {
  computeExtractionScale,
  createInsetQuad,
  isValidQuad,
  normalizeQuadFromPixels,
  rotatedDimensions,
  toPixelQuad,
  type ImageSize,
  type NormalizedQuad,
  type RotationDegrees,
} from './quadGeometry.ts'

export type DocumentScanErrorCode =
  | 'INVALID_INPUT'
  | 'DECODE_FAILED'
  | 'DIMENSION_TOO_LARGE'
  | 'DETECTION_FAILED'
  | 'INVALID_QUAD'
  | 'EXTRACTION_FAILED'
  | 'ENCODE_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'OUTPUT_INVALID'

export class DocumentScanError extends Error {
  readonly code: DocumentScanErrorCode

  constructor(code: DocumentScanErrorCode, message: string) {
    super(message)
    this.name = 'DocumentScanError'
    this.code = code
  }
}

export interface DocumentDetectionResult {
  quad: NormalizedQuad
  width: number
  height: number
  usedFallback: boolean
}

export interface ExtractedDocument {
  blob: Blob
  info: ValidatedImageInfo
}

const DETECTION_MAX_DIMENSION = 800
const MIN_DETECTION_CONFIDENCE = 0.5
const JPEG_QUALITIES = [0.9, 0.8, 0.7, 0.6] as const

async function validateInput(blob: Blob): Promise<ValidatedImageInfo> {
  const result = await validateImageBlob(blob, blob.type)
  if (!result.ok) {
    throw new DocumentScanError('INVALID_INPUT', result.message)
  }
  return result.info
}

async function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement> {
  let objectUrl: string
  try {
    objectUrl = URL.createObjectURL(blob)
  } catch {
    throw new DocumentScanError(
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
    throw new DocumentScanError(
      'DECODE_FAILED',
      'Gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
    )
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function assertDecodedDimensions(image: HTMLImageElement): ImageSize {
  const width = image.naturalWidth
  const height = image.naturalHeight

  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new DocumentScanError(
      'DECODE_FAILED',
      'Dimensi gambar hasil decode tidak valid.',
    )
  }

  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new DocumentScanError(
      'DIMENSION_TOO_LARGE',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }

  if (width * height > MAX_IMAGE_PIXELS) {
    throw new DocumentScanError(
      'DIMENSION_TOO_LARGE',
      'Total piksel gambar melebihi batas aman.',
    )
  }

  return { width, height }
}

function releaseImage(image: HTMLImageElement): void {
  image.removeAttribute('src')
}

async function loadScanic(
  code: Extract<DocumentScanErrorCode, 'DETECTION_FAILED' | 'EXTRACTION_FAILED'>,
): Promise<typeof import('scanic')> {
  try {
    return await import('scanic')
  } catch {
    throw new DocumentScanError(
      code,
      'Mesin pemindai lokal tidak dapat dimuat. Coba muat ulang halaman.',
    )
  }
}

export function drawOrientedImage(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource,
  rotation: RotationDegrees,
  targetWidth: number,
  targetHeight: number,
): void {
  context.save()
  context.clearRect(0, 0, targetWidth, targetHeight)
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'

  if (rotation === 90) {
    context.translate(targetWidth, 0)
    context.rotate(Math.PI / 2)
    context.drawImage(image, 0, 0, targetHeight, targetWidth)
  } else if (rotation === 180) {
    context.translate(targetWidth, targetHeight)
    context.rotate(Math.PI)
    context.drawImage(image, 0, 0, targetWidth, targetHeight)
  } else if (rotation === 270) {
    context.translate(0, targetHeight)
    context.rotate(-Math.PI / 2)
    context.drawImage(image, 0, 0, targetHeight, targetWidth)
  } else {
    context.drawImage(image, 0, 0, targetWidth, targetHeight)
  }

  context.restore()
}

export async function detectDocumentQuad(blob: Blob): Promise<DocumentDetectionResult> {
  await validateInput(blob)

  let image: HTMLImageElement | null = null
  try {
    image = await decodeBlobToImage(blob)
    const dimensions = assertDecodedDimensions(image)
    const scanic = await loadScanic('DETECTION_FAILED')

    let result: Awaited<ReturnType<typeof scanic.scanDocument>>
    try {
      result = await scanic.scanDocument(image, {
        mode: 'detect',
        detector: 'classical',
        maxProcessingDimension: DETECTION_MAX_DIMENSION,
        debug: false,
      })
    } catch {
      throw new DocumentScanError(
        'DETECTION_FAILED',
        'Deteksi tepi dokumen gagal. Coba lagi atau gunakan file lain.',
      )
    }

    if (result.success && result.corners) {
      const quad = normalizeQuadFromPixels(
        result.corners,
        dimensions.width,
        dimensions.height,
      )
      const confidence = typeof result.confidence === 'number' ? result.confidence : 0
      const confident =
        result.isValid !== false && confidence >= MIN_DETECTION_CONFIDENCE

      if (isValidQuad(quad) && confident) {
        return {
          quad,
          width: dimensions.width,
          height: dimensions.height,
          usedFallback: false,
        }
      }
    }

    return {
      quad: createInsetQuad(),
      width: dimensions.width,
      height: dimensions.height,
      usedFallback: true,
    }
  } finally {
    if (image) releaseImage(image)
  }
}

function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob)
        } else {
          reject(
            new DocumentScanError(
              'ENCODE_FAILED',
              'Hasil koreksi sudut gagal dikodekan menjadi JPEG.',
            ),
          )
        }
      },
      'image/jpeg',
      quality,
    )
  })
}

async function encodeJpegWithinLimit(canvas: HTMLCanvasElement): Promise<Blob> {
  for (const quality of JPEG_QUALITIES) {
    const blob = await canvasToJpegBlob(canvas, quality)
    if (blob.size > 0 && blob.size <= MAX_IMAGE_BYTES) {
      return blob
    }
  }

  throw new DocumentScanError(
    'OUTPUT_TOO_LARGE',
    `Hasil koreksi sudut melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`,
  )
}

export async function extractDocumentImage(
  blob: Blob,
  quad: NormalizedQuad,
  rotation: RotationDegrees,
): Promise<ExtractedDocument> {
  await validateInput(blob)

  if (!isValidQuad(quad)) {
    throw new DocumentScanError(
      'INVALID_QUAD',
      'Sudut dokumen tidak valid. Pastikan keempat titik membentuk bidang cembung.',
    )
  }

  let image: HTMLImageElement | null = null
  let workingCanvas: HTMLCanvasElement | null = null
  let outputCanvas: HTMLCanvasElement | null = null

  try {
    image = await decodeBlobToImage(blob)
    const sourceSize = assertDecodedDimensions(image)
    const orientedSize = rotatedDimensions(sourceSize, rotation)
    const scale = computeExtractionScale(quad, orientedSize)

    let input: HTMLImageElement | HTMLCanvasElement = image
    let inputWidth = orientedSize.width
    let inputHeight = orientedSize.height

    if (rotation !== 0 || scale < 1) {
      workingCanvas = document.createElement('canvas')
      workingCanvas.width = Math.max(1, Math.round(orientedSize.width * scale))
      workingCanvas.height = Math.max(1, Math.round(orientedSize.height * scale))
      const context = workingCanvas.getContext('2d')
      if (!context) {
        throw new DocumentScanError(
          'EXTRACTION_FAILED',
          'Kanvas pemroses tidak tersedia di browser ini.',
        )
      }

      drawOrientedImage(
        context,
        image,
        rotation,
        workingCanvas.width,
        workingCanvas.height,
      )
      input = workingCanvas
      inputWidth = workingCanvas.width
      inputHeight = workingCanvas.height
    }

    const pixelQuad = toPixelQuad(quad, inputWidth, inputHeight)
    const scanic = await loadScanic('EXTRACTION_FAILED')

    let result: Awaited<ReturnType<typeof scanic.extractDocument>>
    try {
      result = await scanic.extractDocument(input, pixelQuad, { output: 'canvas' })
    } catch {
      throw new DocumentScanError(
        'EXTRACTION_FAILED',
        'Koreksi sudut gagal diproses. Coba lagi.',
      )
    }

    if (!result.success) {
      throw new DocumentScanError(
        'EXTRACTION_FAILED',
        result.message || 'Koreksi sudut gagal diproses. Coba lagi.',
      )
    }

    if (!(result.output instanceof HTMLCanvasElement)) {
      throw new DocumentScanError(
        'EXTRACTION_FAILED',
        'Hasil koreksi sudut tidak menghasilkan kanvas yang valid.',
      )
    }

    outputCanvas = result.output
    if (
      outputCanvas.width <= 0 ||
      outputCanvas.height <= 0 ||
      outputCanvas.width > MAX_IMAGE_EDGE ||
      outputCanvas.height > MAX_IMAGE_EDGE ||
      outputCanvas.width * outputCanvas.height > MAX_IMAGE_PIXELS
    ) {
      throw new DocumentScanError(
        'OUTPUT_TOO_LARGE',
        'Ukuran hasil koreksi sudut melebihi batas aman.',
      )
    }

    const encoded = await encodeJpegWithinLimit(outputCanvas)
    const validation = await validateImageBlob(encoded, 'image/jpeg')
    if (!validation.ok) {
      throw new DocumentScanError('OUTPUT_INVALID', validation.message)
    }

    return { blob: encoded, info: validation.info }
  } finally {
    if (workingCanvas) {
      workingCanvas.width = 0
      workingCanvas.height = 0
    }
    if (outputCanvas) {
      outputCanvas.width = 0
      outputCanvas.height = 0
    }
    if (image) releaseImage(image)
  }
}
