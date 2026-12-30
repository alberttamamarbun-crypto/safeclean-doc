import { MAX_IMAGE_EDGE, MAX_IMAGE_PIXELS } from './imageValidation.ts'

export interface NormalizedPoint {
  x: number
  y: number
}

export interface NormalizedQuad {
  topLeft: NormalizedPoint
  topRight: NormalizedPoint
  bottomRight: NormalizedPoint
  bottomLeft: NormalizedPoint
}

export interface PixelPoint {
  x: number
  y: number
}

export interface PixelQuad {
  topLeft: PixelPoint
  topRight: PixelPoint
  bottomRight: PixelPoint
  bottomLeft: PixelPoint
}

export interface ImageSize {
  width: number
  height: number
}

export type RotationDegrees = 0 | 90 | 180 | 270

export const DEFAULT_QUAD_INSET = 0.05
export const MIN_QUAD_AREA = 0.001

const MAX_QUAD_INSET = 0.45
const CROSS_EPSILON = 1e-12

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export function clampNormalizedPoint(point: NormalizedPoint): NormalizedPoint {
  return {
    x: clampUnit(point.x),
    y: clampUnit(point.y),
  }
}

export function cloneQuad(quad: NormalizedQuad): NormalizedQuad {
  return {
    topLeft: { ...quad.topLeft },
    topRight: { ...quad.topRight },
    bottomRight: { ...quad.bottomRight },
    bottomLeft: { ...quad.bottomLeft },
  }
}

export function getQuadPoints(
  quad: NormalizedQuad,
): [NormalizedPoint, NormalizedPoint, NormalizedPoint, NormalizedPoint] {
  return [quad.topLeft, quad.topRight, quad.bottomRight, quad.bottomLeft]
}

export function createFullQuad(): NormalizedQuad {
  return {
    topLeft: { x: 0, y: 0 },
    topRight: { x: 1, y: 0 },
    bottomRight: { x: 1, y: 1 },
    bottomLeft: { x: 0, y: 1 },
  }
}

export function createInsetQuad(inset = DEFAULT_QUAD_INSET): NormalizedQuad {
  const safeInset = Math.min(
    MAX_QUAD_INSET,
    Math.max(0, Number.isFinite(inset) ? inset : DEFAULT_QUAD_INSET),
  )
  const far = 1 - safeInset
  return {
    topLeft: { x: safeInset, y: safeInset },
    topRight: { x: far, y: safeInset },
    bottomRight: { x: far, y: far },
    bottomLeft: { x: safeInset, y: far },
  }
}

export function rotateRotationClockwise(rotation: RotationDegrees): RotationDegrees {
  return ((rotation + 90) % 360) as RotationDegrees
}

export function rotatedDimensions(
  size: ImageSize,
  rotation: RotationDegrees,
): ImageSize {
  if (rotation === 90 || rotation === 270) {
    return { width: size.height, height: size.width }
  }
  return { width: size.width, height: size.height }
}

function assertImageSize(width: number, height: number): void {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError('Ukuran gambar harus berupa angka positif yang valid.')
  }
}

export function normalizeQuadFromPixels(
  corners: PixelQuad,
  width: number,
  height: number,
): NormalizedQuad {
  assertImageSize(width, height)
  return {
    topLeft: clampNormalizedPoint({
      x: corners.topLeft.x / width,
      y: corners.topLeft.y / height,
    }),
    topRight: clampNormalizedPoint({
      x: corners.topRight.x / width,
      y: corners.topRight.y / height,
    }),
    bottomRight: clampNormalizedPoint({
      x: corners.bottomRight.x / width,
      y: corners.bottomRight.y / height,
    }),
    bottomLeft: clampNormalizedPoint({
      x: corners.bottomLeft.x / width,
      y: corners.bottomLeft.y / height,
    }),
  }
}

export function toPixelQuad(
  quad: NormalizedQuad,
  width: number,
  height: number,
): PixelQuad {
  assertImageSize(width, height)
  return {
    topLeft: { x: quad.topLeft.x * width, y: quad.topLeft.y * height },
    topRight: { x: quad.topRight.x * width, y: quad.topRight.y * height },
    bottomRight: { x: quad.bottomRight.x * width, y: quad.bottomRight.y * height },
    bottomLeft: { x: quad.bottomLeft.x * width, y: quad.bottomLeft.y * height },
  }
}

export function rotateQuadClockwise(quad: NormalizedQuad): NormalizedQuad {
  const rotate = (point: NormalizedPoint): NormalizedPoint => ({
    x: 1 - point.y,
    y: point.x,
  })
  return {
    topLeft: rotate(quad.bottomLeft),
    topRight: rotate(quad.topLeft),
    bottomRight: rotate(quad.topRight),
    bottomLeft: rotate(quad.bottomRight),
  }
}

function signedArea(points: NormalizedPoint[]): number {
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    sum += current.x * next.y - next.x * current.y
  }
  return sum / 2
}

export function isValidQuad(quad: NormalizedQuad): boolean {
  const points = getQuadPoints(quad)

  for (const point of points) {
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x < 0 ||
      point.x > 1 ||
      point.y < 0 ||
      point.y > 1
    ) {
      return false
    }
  }

  if (Math.abs(signedArea(points)) < MIN_QUAD_AREA) return false

  let windingSign = 0
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % points.length]
    const c = points[(index + 2) % points.length]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (!Number.isFinite(cross) || Math.abs(cross) <= CROSS_EPSILON) return false
    const sign = Math.sign(cross)
    if (windingSign === 0) {
      windingSign = sign
    } else if (sign !== windingSign) {
      return false
    }
  }

  return true
}

function distance(a: PixelPoint, b: PixelPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function estimateOutputSize(
  quad: NormalizedQuad,
  sourceSize: ImageSize,
): ImageSize {
  const pixels = toPixelQuad(quad, sourceSize.width, sourceSize.height)
  const width = Math.max(
    distance(pixels.topLeft, pixels.topRight),
    distance(pixels.bottomLeft, pixels.bottomRight),
  )
  const height = Math.max(
    distance(pixels.topLeft, pixels.bottomLeft),
    distance(pixels.topRight, pixels.bottomRight),
  )
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  }
}

export function computeExtractionScale(
  quad: NormalizedQuad,
  sourceSize: ImageSize,
  maxEdge = MAX_IMAGE_EDGE,
  maxPixels = MAX_IMAGE_PIXELS,
): number {
  const output = estimateOutputSize(quad, sourceSize)
  const safeMaxEdge = Math.max(1, maxEdge)
  const safeMaxPixels = Math.max(1, maxPixels)
  let scale = 1

  const longest = Math.max(output.width, output.height)
  if (longest > safeMaxEdge) {
    scale = Math.min(scale, Math.max(1, safeMaxEdge - 2) / longest)
  }

  const area = output.width * output.height
  if (area > safeMaxPixels) {
    const pixelTarget = Math.max(1, (safeMaxPixels - 1024) * 0.99)
    scale = Math.min(scale, Math.sqrt(pixelTarget / area))
  }

  if (!Number.isFinite(scale) || scale <= 0) return 0.0001
  return Math.min(1, Math.max(0.0001, scale))
}
