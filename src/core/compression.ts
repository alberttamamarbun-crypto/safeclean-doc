import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  validateImageBlob,
} from './imageValidation.ts'
import type { ExportPreset } from './session.ts'

export const EXPORT_PRESET_LABELS: Record<ExportPreset, string> = {
  original: 'Asli (Tanpa Kompresi)',
  '1MB': '1 MB',
  '500KB': '500 KB',
  '200KB': '200 KB',
}

export const EXPORT_PRESET_TARGETS: Readonly<
  Record<Exclude<ExportPreset, 'original'>, number>
> = {
  '200KB': 200_000,
  '500KB': 500_000,
  '1MB': 1_000_000,
}

export const MAX_PDF_COMPRESSION_ROUNDS = 3
export const MIN_COMPRESSED_EDGE = 480
export const MAX_COMPRESSED_MIN_EDGE = 640
export const MAX_COMPRESSED_EDGE = 2000
export const MAX_SCALE_STEPS = 6
export const MAX_QUALITY_SEARCH_STEPS = 6
export const MIN_JPEG_QUALITY = 0.25
export const MAX_JPEG_QUALITY = 0.92
export const ORIGINAL_JPEG_QUALITY = 0.95
const ASSEMBLY_BUDGET_FACTOR = 0.94
const ROUND_BUDGET_FACTORS = [1, 0.82, 0.67] as const

export type CompressionErrorCode =
  | 'CANCELLED'
  | 'INVALID_INPUT'
  | 'INVALID_PRESET'
  | 'DECODE_FAILED'
  | 'DIMENSION_TOO_LARGE'
  | 'CANVAS_UNAVAILABLE'
  | 'ENCODE_FAILED'
  | 'OUTPUT_TOO_LARGE'

export class CompressionError extends Error {
  readonly code: CompressionErrorCode

  constructor(code: CompressionErrorCode, message: string) {
    super(message)
    this.name = 'CompressionError'
    this.code = code
  }
}

export interface JpegEncodeOptions {
  targetBytes?: number
  maxEdge?: number
  minEdge?: number
  signal?: AbortSignal
}

export interface JpegEncodeResult {
  blob: Blob
  width: number
  height: number
  quality: number
  targetBytes?: number
  targetMet: boolean
  scaleSteps: number
}

interface EncodedCandidate {
  blob: Blob
  quality: number
}

interface QualitySearchResult {
  candidate: EncodedCandidate
  fits: boolean
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CompressionError('CANCELLED', 'Ekspor dibatalkan.')
  }
}

function trimDecimal(value: string): string {
  return value.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

export function formatDecimalBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (safe < 1000) return `${Math.round(safe)} B`
  if (safe < 1_000_000) {
    const digits = safe < 10_000 ? 2 : 1
    return `${trimDecimal((safe / 1000).toFixed(digits))} KB`
  }
  return `${trimDecimal((safe / 1_000_000).toFixed(2))} MB`
}

export function getPresetTargetBytes(preset: ExportPreset): number | null {
  if (preset === 'original') return null
  const target = EXPORT_PRESET_TARGETS[preset]
  if (target === undefined) {
    throw new CompressionError('INVALID_PRESET', 'Preset ekspor tidak dikenal.')
  }
  return target
}

export function calculatePageBudget(
  totalTargetBytes: number,
  pageCount: number,
  round: number,
): number {
  if (
    !Number.isFinite(totalTargetBytes) ||
    totalTargetBytes <= 0 ||
    !Number.isInteger(pageCount) ||
    pageCount <= 0
  ) {
    throw new CompressionError('INVALID_INPUT', 'Anggaran ukuran ekspor tidak valid.')
  }
  const safeRound = Math.min(
    MAX_PDF_COMPRESSION_ROUNDS - 1,
    Math.max(0, Math.floor(round)),
  )
  const factor = ROUND_BUDGET_FACTORS[safeRound] ?? 1
  const baseBudget = Math.floor(
    (totalTargetBytes * ASSEMBLY_BUDGET_FACTOR) / pageCount,
  )
  return Math.max(1024, Math.floor(baseBudget * factor))
}

export function calculateScaleDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxEdge: number,
): { width: number; height: number } {
  const sourceLongEdge = Math.max(sourceWidth, sourceHeight)
  if (sourceLongEdge <= 0 || !Number.isFinite(sourceLongEdge)) {
    throw new CompressionError('DIMENSION_TOO_LARGE', 'Dimensi gambar tidak valid.')
  }
  const scale = Math.min(1, maxEdge / sourceLongEdge)
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  }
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
    throw new CompressionError(
      'DECODE_FAILED',
      'Dimensi gambar hasil decode tidak valid.',
    )
  }
  if (
    width > MAX_IMAGE_EDGE ||
    height > MAX_IMAGE_EDGE ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new CompressionError(
      'DIMENSION_TOO_LARGE',
      'Dimensi gambar melebihi batas aman.',
    )
  }
  return { width, height }
}

function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.size <= 0) {
            reject(
              new CompressionError(
                'ENCODE_FAILED',
                'Gambar gagal dikodekan menjadi JPEG.',
              ),
            )
            return
          }
          resolve(blob)
        },
        'image/jpeg',
        quality,
      )
    } catch {
      reject(
        new CompressionError(
          'ENCODE_FAILED',
          'Gambar gagal dikodekan menjadi JPEG.',
        ),
      )
    }
  })
}

async function encodeAtQuality(
  canvas: HTMLCanvasElement,
  quality: number,
  signal?: AbortSignal,
): Promise<Blob> {
  throwIfAborted(signal)
  const blob = await canvasToJpegBlob(canvas, quality)
  throwIfAborted(signal)
  return blob
}

async function searchQualityAtScale(
  canvas: HTMLCanvasElement,
  targetBytes: number,
  signal?: AbortSignal,
): Promise<QualitySearchResult> {
  const topBlob = await encodeAtQuality(
    canvas,
    MAX_JPEG_QUALITY,
    signal,
  )
  let smallest: EncodedCandidate = {
    blob: topBlob,
    quality: MAX_JPEG_QUALITY,
  }
  if (topBlob.size <= targetBytes) {
    return { candidate: smallest, fits: true }
  }

  let low = MIN_JPEG_QUALITY
  let high = MAX_JPEG_QUALITY
  let bestFit: EncodedCandidate | null = null

  for (let step = 0; step < MAX_QUALITY_SEARCH_STEPS; step += 1) {
    throwIfAborted(signal)
    const quality = (low + high) / 2
    const blob = await encodeAtQuality(canvas, quality, signal)
    if (blob.size < smallest.blob.size) {
      smallest = { blob, quality }
    }
    if (blob.size <= targetBytes) {
      bestFit = { blob, quality }
      low = quality
    } else {
      high = quality
    }
  }

  if (bestFit) {
    return { candidate: bestFit, fits: true }
  }
  return { candidate: smallest, fits: false }
}

function drawResizedImage(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  width: number,
  height: number,
): void {
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height

  const context = canvas.getContext('2d')
  if (!context) {
    throw new CompressionError(
      'CANVAS_UNAVAILABLE',
      'Kanvas pemroses tidak tersedia di browser ini.',
    )
  }
  context.imageSmoothingEnabled = true
  if ('imageSmoothingQuality' in context) {
    context.imageSmoothingQuality = 'high'
  }
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
}

export async function encodeJpegFromBlob(
  sourceBlob: Blob,
  options: JpegEncodeOptions = {},
): Promise<JpegEncodeResult> {
  throwIfAborted(options.signal)
  if (!(sourceBlob instanceof Blob) || sourceBlob.size <= 0) {
    throw new CompressionError('INVALID_INPUT', 'Gambar tidak valid untuk diekspor.')
  }
  if (sourceBlob.size > MAX_IMAGE_BYTES) {
    throw new CompressionError(
      'INVALID_INPUT',
      'Ukuran gambar melebihi batas aman ekspor.',
    )
  }

  const validation = await validateImageBlob(sourceBlob, sourceBlob.type)
  if (!validation.ok) {
    throw new CompressionError('INVALID_INPUT', validation.message)
  }

  const targetBytes = options.targetBytes
  if (
    targetBytes !== undefined &&
    (!Number.isFinite(targetBytes) || targetBytes <= 0)
  ) {
    throw new CompressionError('INVALID_INPUT', 'Target ukuran JPEG tidak valid.')
  }

  let objectUrl: string | null = null
  let image: HTMLImageElement | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    try {
      objectUrl = URL.createObjectURL(sourceBlob)
    } catch {
      throw new CompressionError(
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
      throw new CompressionError(
        'DECODE_FAILED',
        'Gambar tidak dapat dibaca. File mungkin rusak atau tidak didukung.',
      )
    }
    throwIfAborted(options.signal)

    const source = assertDecodedDimensions(image)
    canvas = document.createElement('canvas')
    if (!canvas.getContext('2d')) {
      throw new CompressionError(
        'CANVAS_UNAVAILABLE',
        'Kanvas pemroses tidak tersedia di browser ini.',
      )
    }

    if (targetBytes === undefined) {
      const width = source.width
      const height = source.height
      drawResizedImage(canvas, image, width, height)
      const blob = await encodeAtQuality(
        canvas,
        ORIGINAL_JPEG_QUALITY,
        options.signal,
      )
      if (blob.size > MAX_IMAGE_BYTES) {
        throw new CompressionError(
          'OUTPUT_TOO_LARGE',
          'Ukuran JPEG hasil ekspor melebihi batas aman.',
        )
      }
      return {
        blob,
        width,
        height,
        quality: ORIGINAL_JPEG_QUALITY,
        targetMet: true,
        scaleSteps: 1,
      }
    }

    const sourceLongEdge = Math.max(source.width, source.height)
    const requestedMaxEdge =
      options.maxEdge !== undefined && Number.isFinite(options.maxEdge)
        ? options.maxEdge
        : MAX_COMPRESSED_EDGE
    const startEdge = Math.max(
      1,
      Math.min(sourceLongEdge, Math.floor(requestedMaxEdge)),
    )
    const requestedMinEdge =
      options.minEdge !== undefined && Number.isFinite(options.minEdge)
        ? options.minEdge
        : MIN_COMPRESSED_EDGE
    const minEdge = Math.min(
      startEdge,
      Math.max(
        MIN_COMPRESSED_EDGE,
        Math.min(MAX_COMPRESSED_MIN_EDGE, Math.floor(requestedMinEdge)),
      ),
    )

    let edge = startEdge
    let best: JpegEncodeResult | null = null

    for (let step = 0; step < MAX_SCALE_STEPS; step += 1) {
      throwIfAborted(options.signal)
      const { width, height } = calculateScaleDimensions(
        source.width,
        source.height,
        edge,
      )
      drawResizedImage(canvas, image, width, height)
      const searched = await searchQualityAtScale(
        canvas,
        targetBytes,
        options.signal,
      )
      const candidate: JpegEncodeResult = {
        blob: searched.candidate.blob,
        width,
        height,
        quality: searched.candidate.quality,
        targetBytes,
        targetMet: searched.fits,
        scaleSteps: step + 1,
      }
      if (searched.fits) {
        if (candidate.blob.size > MAX_IMAGE_BYTES) {
          throw new CompressionError(
            'OUTPUT_TOO_LARGE',
            'Ukuran JPEG hasil ekspor melebihi batas aman.',
          )
        }
        return candidate
      }
      if (!best || candidate.blob.size < best.blob.size) {
        best = candidate
      }
      if (edge <= minEdge) break
      const nextEdge = Math.max(minEdge, Math.floor(edge * 0.8))
      if (nextEdge === edge) break
      edge = nextEdge
    }

    if (!best) {
      throw new CompressionError(
        'ENCODE_FAILED',
        'Gambar gagal dikodekan menjadi JPEG.',
      )
    }
    if (best.blob.size > MAX_IMAGE_BYTES) {
      throw new CompressionError(
        'OUTPUT_TOO_LARGE',
        'Ukuran JPEG hasil ekspor melebihi batas aman.',
      )
    }
    return best
  } finally {
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
    if (image) image.removeAttribute('src')
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}
