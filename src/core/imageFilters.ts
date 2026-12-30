import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
} from './imageValidation.ts'

export const DOCUMENT_FILTERS = [
  'original',
  'color-enhance',
  'grayscale',
  'bw',
] as const

export type DocumentFilter = (typeof DOCUMENT_FILTERS)[number]

export const DOCUMENT_FILTER_LABELS: Record<DocumentFilter, string> = {
  original: 'Asli',
  'color-enhance': 'Warna Jelas',
  grayscale: 'Abu-abu',
  bw: 'Hitam-Putih',
}

const BRADLEY_THRESHOLD = 0.15
const ENHANCE_BRIGHTNESS = 6
const ENHANCE_CONTRAST = 1.12
const ENHANCE_SATURATION = 1.16

function validateInput(
  src: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new RangeError('Ukuran gambar harus berupa bilangan bulat positif.')
  }

  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new RangeError(
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }

  const pixels = width * height
  if (!Number.isSafeInteger(pixels) || pixels > MAX_IMAGE_PIXELS) {
    throw new RangeError('Total piksel gambar melebihi batas aman.')
  }

  if (!src || src.length !== pixels * 4) {
    throw new RangeError(
      'Panjang data piksel tidak sesuai dengan dimensi gambar.',
    )
  }
}

function luminance(red: number, green: number, blue: number): number {
  return Math.round(0.299 * red + 0.587 * green + 0.114 * blue)
}

function applyColorEnhance(
  src: Uint8ClampedArray,
  pixels: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length)

  for (let pixel = 0, index = 0; pixel < pixels; pixel += 1, index += 4) {
    const red = src[index]
    const green = src[index + 1]
    const blue = src[index + 2]
    const gray = 0.299 * red + 0.587 * green + 0.114 * blue

    const enhancedRed =
      (red + (red - gray) * (ENHANCE_SATURATION - 1) - 128) * ENHANCE_CONTRAST +
      128 +
      ENHANCE_BRIGHTNESS
    const enhancedGreen =
      (green + (green - gray) * (ENHANCE_SATURATION - 1) - 128) *
        ENHANCE_CONTRAST +
      128 +
      ENHANCE_BRIGHTNESS
    const enhancedBlue =
      (blue + (blue - gray) * (ENHANCE_SATURATION - 1) - 128) *
        ENHANCE_CONTRAST +
      128 +
      ENHANCE_BRIGHTNESS

    out[index] = Math.round(enhancedRed)
    out[index + 1] = Math.round(enhancedGreen)
    out[index + 2] = Math.round(enhancedBlue)
    out[index + 3] = src[index + 3]
  }

  return out
}

function applyGrayscale(
  src: Uint8ClampedArray,
  pixels: number,
): Uint8ClampedArray {
  const values = new Uint8Array(pixels)
  let min = 255
  let max = 0

  for (let pixel = 0, index = 0; pixel < pixels; pixel += 1, index += 4) {
    const value = luminance(src[index], src[index + 1], src[index + 2])
    values[pixel] = value
    if (value < min) min = value
    if (value > max) max = value
  }

  const range = max - min
  const out = new Uint8ClampedArray(src.length)

  for (let pixel = 0, index = 0; pixel < pixels; pixel += 1, index += 4) {
    const value =
      range === 0
        ? values[pixel]
        : Math.round(((values[pixel] - min) * 255) / range)
    out[index] = value
    out[index + 1] = value
    out[index + 2] = value
    out[index + 3] = src[index + 3]
  }

  return out
}

function applyBlackWhite(
  src: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const pixels = width * height
  const values = new Uint8Array(pixels)

  for (let pixel = 0, index = 0; pixel < pixels; pixel += 1, index += 4) {
    values[pixel] = luminance(src[index], src[index + 1], src[index + 2])
  }

  const radius = Math.max(1, Math.floor(Math.min(width, height) / 8))
  const columnSums = new Uint32Array(width)
  const columnCounts = new Uint32Array(width)

  for (let x = 0; x < width; x += 1) {
    const left = Math.max(0, x - radius)
    const right = Math.min(width - 1, x + radius)
    columnCounts[x] = right - left + 1
  }

  function addRow(row: number, direction: 1 | -1): void {
    const rowStart = row * width
    let sum = 0
    let right = Math.min(width - 1, radius)

    for (let x = 0; x <= right; x += 1) {
      sum += values[rowStart + x]
    }

    for (let x = 0; x < width; x += 1) {
      if (x > 0) {
        const entering = x + radius
        if (entering < width) {
          sum += values[rowStart + entering]
        }
        const leaving = x - radius - 1
        if (leaving >= 0) {
          sum -= values[rowStart + leaving]
        }
      }

      if (direction === 1) {
        columnSums[x] += sum
      } else {
        columnSums[x] -= sum
      }
    }
  }

  const initialBottom = Math.min(height - 1, radius)
  for (let row = 0; row <= initialBottom; row += 1) {
    addRow(row, 1)
  }

  const out = new Uint8ClampedArray(src.length)
  const thresholdFactor = 1 - BRADLEY_THRESHOLD

  for (let y = 0; y < height; y += 1) {
    const rowTop = Math.max(0, y - radius)
    const rowBottom = Math.min(height - 1, y + radius)
    const rowCount = rowBottom - rowTop + 1

    if (y > 0) {
      const enteringRow = y + radius
      if (enteringRow < height) {
        addRow(enteringRow, 1)
      }
      const leavingRow = y - radius - 1
      if (leavingRow >= 0) {
        addRow(leavingRow, -1)
      }
    }

    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x
      const count = columnCounts[x] * rowCount
      const threshold = (columnSums[x] / count) * thresholdFactor
      const value = values[pixel] < threshold ? 0 : 255
      const index = pixel * 4

      out[index] = value
      out[index + 1] = value
      out[index + 2] = value
      out[index + 3] = src[index + 3]
    }
  }

  return out
}

export function applyFilterToImageData(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  filter: DocumentFilter,
): Uint8ClampedArray {
  validateInput(src, width, height)
  const pixels = width * height

  switch (filter) {
    case 'original':
      return new Uint8ClampedArray(src)
    case 'color-enhance':
      return applyColorEnhance(src, pixels)
    case 'grayscale':
      return applyGrayscale(src, pixels)
    case 'bw':
      return applyBlackWhite(src, width, height)
    default:
      throw new RangeError('Filter dokumen tidak dikenal.')
  }
}
