export const ALLOWED_IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const

export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIMES)[number]

export type ImageFormat = 'jpeg' | 'png' | 'webp'

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024
export const MAX_IMAGE_EDGE = 8192
export const MAX_IMAGE_PIXELS = 25_000_000
export const MAX_HEADER_BYTES = 1024 * 1024

export interface ImageDimensions {
  width: number
  height: number
}

export interface ValidatedImageInfo {
  mime: AllowedImageMime
  format: ImageFormat
  width: number
  height: number
  bytes: number
}

export type ImageValidationErrorCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_TYPE'
  | 'TYPE_MISMATCH'
  | 'INVALID_HEADER'
  | 'DIMENSION_TOO_LARGE'
  | 'PIXELS_TOO_HIGH'

export type ImageValidationResult =
  | { ok: true; info: ValidatedImageInfo }
  | { ok: false; code: ImageValidationErrorCode; message: string }

const FORMAT_MIME: Record<ImageFormat, AllowedImageMime> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.length) return false
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false
  }
  return true
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1]
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  )
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  )
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  return signature.every((value, index) => bytes[index] === value)
}

export function detectImageType(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg'
  }
  if (hasPngSignature(bytes)) {
    return 'png'
  }
  if (
    bytes.length >= 12 &&
    matchesAscii(bytes, 0, 'RIFF') &&
    matchesAscii(bytes, 8, 'WEBP')
  ) {
    return 'webp'
  }
  return null
}

function parsePngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 33 || !hasPngSignature(bytes)) return null
  if (readU32BE(bytes, 8) !== 13) return null
  if (!matchesAscii(bytes, 12, 'IHDR')) return null
  const width = readU32BE(bytes, 16)
  const height = readU32BE(bytes, 20)
  if (width === 0 || height === 0) return null
  if (width > 0x7fffffff || height > 0x7fffffff) return null
  return { width, height }
}

function isSofMarker(marker: number): boolean {
  if (marker < 0xc0 || marker > 0xcf) return false
  return marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

function parseJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null

    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1
    }
    if (offset >= bytes.length) return null

    const marker = bytes[offset]
    offset += 1

    if (marker === 0x00 || marker === 0xd8) return null
    if (marker === 0xda || marker === 0xd9) return null
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue

    if (offset + 2 > bytes.length) return null
    const segmentLength = readU16BE(bytes, offset)
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null

    if (isSofMarker(marker)) {
      if (segmentLength < 8) return null
      const height = readU16BE(bytes, offset + 3)
      const width = readU16BE(bytes, offset + 5)
      if (width === 0 || height === 0) return null
      return { width, height }
    }

    offset += segmentLength
  }

  return null
}

function parseWebpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 20) return null
  if (!matchesAscii(bytes, 0, 'RIFF') || !matchesAscii(bytes, 8, 'WEBP')) return null

  const chunkType = String.fromCharCode(
    bytes[12],
    bytes[13],
    bytes[14],
    bytes[15],
  )
  const chunkSize = readU32LE(bytes, 16)

  if (chunkType === 'VP8X') {
    if (chunkSize < 10 || bytes.length < 30) return null
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
    return { width, height }
  }

  if (chunkType === 'VP8 ') {
    if (chunkSize < 10 || bytes.length < 30) return null
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    const width = readU16LE(bytes, 26) & 0x3fff
    const height = readU16LE(bytes, 28) & 0x3fff
    if (width === 0 || height === 0) return null
    return { width, height }
  }

  if (chunkType === 'VP8L') {
    if (chunkSize < 5 || bytes.length < 25) return null
    if (bytes[20] !== 0x2f) return null
    const bits = readU32LE(bytes, 21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >>> 14) & 0x3fff) + 1
    return { width, height }
  }

  return null
}

export function parseImageDimensions(
  bytes: Uint8Array,
  format: ImageFormat,
): ImageDimensions | null {
  if (format === 'png') return parsePngDimensions(bytes)
  if (format === 'jpeg') return parseJpegDimensions(bytes)
  return parseWebpDimensions(bytes)
}

function failure(
  code: ImageValidationErrorCode,
  message: string,
): ImageValidationResult {
  return { ok: false, code, message }
}

export async function validateImageBlob(
  blob: Blob,
  declaredMime: string,
): Promise<ImageValidationResult> {
  const normalizedMime = declaredMime.split(';')[0]?.trim().toLowerCase() ?? ''

  if (!(ALLOWED_IMAGE_MIMES as readonly string[]).includes(normalizedMime)) {
    return failure(
      'UNSUPPORTED_TYPE',
      'Format file tidak didukung. Gunakan JPG, PNG, atau WebP.',
    )
  }

  if (blob.size <= 0) {
    return failure('EMPTY_FILE', 'File kosong atau tidak dapat dibaca.')
  }

  if (blob.size > MAX_IMAGE_BYTES) {
    return failure(
      'FILE_TOO_LARGE',
      `Ukuran file melebihi batas ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`,
    )
  }

  let headerBytes: Uint8Array
  try {
    const buffer = await blob.slice(0, MAX_HEADER_BYTES).arrayBuffer()
    headerBytes = new Uint8Array(buffer)
  } catch {
    return failure('INVALID_HEADER', 'Header gambar tidak dapat dibaca.')
  }

  const format = detectImageType(headerBytes)
  if (!format) {
    return failure(
      'UNSUPPORTED_TYPE',
      'Format file tidak didukung. Gunakan JPG, PNG, atau WebP.',
    )
  }

  const detectedMime = FORMAT_MIME[format]
  if (detectedMime !== normalizedMime) {
    return failure(
      'TYPE_MISMATCH',
      'Isi file tidak sesuai dengan tipe MIME yang dinyatakan.',
    )
  }

  const dimensions = parseImageDimensions(headerBytes, format)
  if (!dimensions) {
    return failure('INVALID_HEADER', 'Struktur gambar tidak valid atau rusak.')
  }

  if (dimensions.width > MAX_IMAGE_EDGE || dimensions.height > MAX_IMAGE_EDGE) {
    return failure(
      'DIMENSION_TOO_LARGE',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }

  if (dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) {
    return failure(
      'PIXELS_TOO_HIGH',
      'Total piksel gambar melebihi batas aman.',
    )
  }

  return {
    ok: true,
    info: {
      mime: detectedMime,
      format,
      width: dimensions.width,
      height: dimensions.height,
      bytes: blob.size,
    },
  }
}
