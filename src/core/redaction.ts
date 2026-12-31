import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
} from './imageValidation.ts'

export const MAX_REDACTION_REGIONS = 64
export const MIN_REDACTION_SIZE = 0.004
export const DEFAULT_REDACTION_RGB: readonly [number, number, number] = [
  0, 0, 0,
]

export type RedactionPoint = {
  x: number
  y: number
}

export type RedactionRegion = {
  x: number
  y: number
  width: number
  height: number
}

export type PixelRect = {
  left: number
  top: number
  right: number
  bottom: number
}

export type RedactionErrorCode =
  | 'INVALID_DIMENSIONS'
  | 'INVALID_BUFFER'
  | 'INVALID_REGION'
  | 'TOO_MANY_REGIONS'
  | 'INVALID_COLOR'

export class RedactionError extends Error {
  readonly code: RedactionErrorCode

  constructor(code: RedactionErrorCode, message: string) {
    super(message)
    this.name = 'RedactionError'
    this.code = code
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function createRedactionRegion(
  start: RedactionPoint,
  end: RedactionPoint,
): RedactionRegion | null {
  if (
    !Number.isFinite(start.x) ||
    !Number.isFinite(start.y) ||
    !Number.isFinite(end.x) ||
    !Number.isFinite(end.y)
  ) {
    return null
  }

  const left = clamp01(Math.min(start.x, end.x))
  const right = clamp01(Math.max(start.x, end.x))
  const top = clamp01(Math.min(start.y, end.y))
  const bottom = clamp01(Math.max(start.y, end.y))
  const width = right - left
  const height = bottom - top

  const epsilon = 1e-9
  if (
    width + epsilon < MIN_REDACTION_SIZE ||
    height + epsilon < MIN_REDACTION_SIZE
  ) {
    return null
  }
  return { x: left, y: top, width, height }
}

export function normalizeRedactionRegion(
  region: RedactionRegion,
): RedactionRegion | null {
  const x = region?.x
  const y = region?.y
  const width = region?.width
  const height = region?.height
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null
  }

  const x1 = x
  const x2 = x + width
  const y1 = y
  const y2 = y + height
  if (
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null
  }

  const left = clamp01(Math.min(x1, x2))
  const right = clamp01(Math.max(x1, x2))
  const top = clamp01(Math.min(y1, y2))
  const bottom = clamp01(Math.max(y1, y2))
  const normalizedWidth = right - left
  const normalizedHeight = bottom - top

  if (normalizedWidth <= 0 || normalizedHeight <= 0) return null
  return {
    x: left,
    y: top,
    width: normalizedWidth,
    height: normalizedHeight,
  }
}

export function normalizeRedactionRegions(
  regions: RedactionRegion[],
): RedactionRegion[] {
  if (!Array.isArray(regions)) {
    throw new RedactionError(
      'INVALID_REGION',
      'Daftar area sensor tidak valid.',
    )
  }
  if (regions.length > MAX_REDACTION_REGIONS) {
    throw new RedactionError(
      'TOO_MANY_REGIONS',
      `Jumlah area sensor melebihi batas ${MAX_REDACTION_REGIONS}.`,
    )
  }

  const normalizedRegions: RedactionRegion[] = []
  for (const region of regions) {
    const normalized = normalizeRedactionRegion(region)
    if (normalized) normalizedRegions.push(normalized)
  }
  return normalizedRegions
}

export function toPixelRect(
  region: RedactionRegion,
  width: number,
  height: number,
): PixelRect | null {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null
  }

  const normalized = normalizeRedactionRegion(region)
  if (!normalized) return null

  const left = clampInt(Math.floor(normalized.x * width), 0, width)
  const top = clampInt(Math.floor(normalized.y * height), 0, height)
  const right = clampInt(
    Math.ceil((normalized.x + normalized.width) * width),
    0,
    width,
  )
  const bottom = clampInt(
    Math.ceil((normalized.y + normalized.height) * height),
    0,
    height,
  )

  if (right <= left || bottom <= top) return null
  return { left, top, right, bottom }
}

function validateImageDataSize(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new RedactionError(
      'INVALID_DIMENSIONS',
      'Dimensi gambar untuk sensor tidak valid.',
    )
  }
  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new RedactionError(
      'INVALID_DIMENSIONS',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new RedactionError(
      'INVALID_DIMENSIONS',
      'Total piksel gambar melebihi batas aman.',
    )
  }
}

function normalizeFillRgb(
  fillRgb: readonly [number, number, number],
): [number, number, number] {
  if (!Array.isArray(fillRgb) || fillRgb.length !== 3) {
    throw new RedactionError(
      'INVALID_COLOR',
      'Warna sensor harus berupa tiga komponen RGB.',
    )
  }
  const [red, green, blue] = fillRgb
  if (
    !Number.isInteger(red) ||
    !Number.isInteger(green) ||
    !Number.isInteger(blue) ||
    red < 0 ||
    red > 255 ||
    green < 0 ||
    green > 255 ||
    blue < 0 ||
    blue > 255
  ) {
    throw new RedactionError(
      'INVALID_COLOR',
      'Komponen warna sensor harus bilangan bulat 0 sampai 255.',
    )
  }
  return [red, green, blue]
}

export function applyRedactionsToImageData(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  regions: RedactionRegion[],
  fillRgb: readonly [number, number, number] = DEFAULT_REDACTION_RGB,
): Uint8ClampedArray {
  validateImageDataSize(width, height)

  if (!(src instanceof Uint8ClampedArray)) {
    throw new RedactionError(
      'INVALID_BUFFER',
      'Buffer piksel gambar tidak valid.',
    )
  }
  const expectedLength = width * height * 4
  if (src.length !== expectedLength) {
    throw new RedactionError(
      'INVALID_BUFFER',
      'Panjang buffer piksel tidak sesuai dengan dimensi gambar.',
    )
  }

  const [red, green, blue] = normalizeFillRgb(fillRgb)
  const normalizedRegions = normalizeRedactionRegions(regions)
  const output = new Uint8ClampedArray(src)

  for (const region of normalizedRegions) {
    const rect = toPixelRect(region, width, height)
    if (!rect) continue

    for (let y = rect.top; y < rect.bottom; y += 1) {
      let index = (y * width + rect.left) * 4
      for (let x = rect.left; x < rect.right; x += 1) {
        output[index] = red
        output[index + 1] = green
        output[index + 2] = blue
        output[index + 3] = 255
        index += 4
      }
    }
  }

  return output
}
