import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
} from './imageValidation.ts'

export const MAX_WATERMARK_TEXT_LENGTH = 80
export const MAX_WATERMARK_TILES = 64

export const WATERMARK_LAYOUTS = ['tiled', 'center'] as const
export type WatermarkLayout = (typeof WATERMARK_LAYOUTS)[number]

export const WATERMARK_COLORS = ['dark', 'light', 'gray'] as const
export type WatermarkColor = (typeof WATERMARK_COLORS)[number]

export const WATERMARK_COLOR_HEX: Record<WatermarkColor, string> = {
  dark: '#111827',
  light: '#f8fafc',
  gray: '#64748b',
}

export interface WatermarkConfig {
  text: string
  opacity: number
  angleDeg: number
  scale: number
  layout: WatermarkLayout
  color: WatermarkColor
}

export interface WatermarkPlacement {
  x: number
  y: number
  fontSize: number
  maxWidth: number
  rotationDeg: number
}

export interface WatermarkPreset {
  id: string
  label: string
  text: string
}

export const WATERMARK_PRESETS: readonly WatermarkPreset[] = [
  {
    id: 'verification',
    label: 'Hanya untuk verifikasi',
    text: 'HANYA UNTUK VERIFIKASI',
  },
  {
    id: 'copy',
    label: 'Salinan dokumen',
    text: 'SALINAN DOKUMEN',
  },
  {
    id: 'confidential',
    label: 'Rahasia',
    text: 'CONFIDENTIAL',
  },
]

export const DEFAULT_WATERMARK_CONFIG: Readonly<WatermarkConfig> = {
  text: 'HANYA UNTUK VERIFIKASI',
  opacity: 0.18,
  angleDeg: -30,
  scale: 1,
  layout: 'tiled',
  color: 'dark',
}

export const WATERMARK_LIMITS = {
  opacity: { min: 0.05, max: 0.6 },
  angleDeg: { min: -45, max: 45 },
  scale: { min: 0.5, max: 2 },
} as const

export type WatermarkErrorCode =
  | 'EMPTY_TEXT'
  | 'INVALID_CONFIG'
  | 'INVALID_DIMENSIONS'

export class WatermarkError extends Error {
  readonly code: WatermarkErrorCode

  constructor(code: WatermarkErrorCode, message: string) {
    super(message)
    this.name = 'WatermarkError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWatermarkLayout(value: unknown): value is WatermarkLayout {
  return (
    typeof value === 'string' &&
    (WATERMARK_LAYOUTS as readonly string[]).includes(value)
  )
}

function isWatermarkColor(value: unknown): value is WatermarkColor {
  return (
    typeof value === 'string' &&
    (WATERMARK_COLORS as readonly string[]).includes(value)
  )
}

function normalizeNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function sanitizeWatermarkText(value: unknown): string {
  if (typeof value !== 'string') return ''
  const withSpaces = value.replace(/[\t\n\v\f\r]/g, ' ')
  const withoutControls = withSpaces.replace(
    /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g,
    '',
  )
  const collapsed = withoutControls.replace(/\s+/g, ' ').trim()
  return collapsed.slice(0, MAX_WATERMARK_TEXT_LENGTH).trim()
}

export function normalizeWatermarkConfig(input: unknown): WatermarkConfig {
  const source = isRecord(input) ? input : {}
  return {
    text:
      typeof source.text === 'string'
        ? sanitizeWatermarkText(source.text)
        : DEFAULT_WATERMARK_CONFIG.text,
    opacity: normalizeNumber(
      source.opacity,
      DEFAULT_WATERMARK_CONFIG.opacity,
      WATERMARK_LIMITS.opacity.min,
      WATERMARK_LIMITS.opacity.max,
    ),
    angleDeg: normalizeNumber(
      source.angleDeg,
      DEFAULT_WATERMARK_CONFIG.angleDeg,
      WATERMARK_LIMITS.angleDeg.min,
      WATERMARK_LIMITS.angleDeg.max,
    ),
    scale: normalizeNumber(
      source.scale,
      DEFAULT_WATERMARK_CONFIG.scale,
      WATERMARK_LIMITS.scale.min,
      WATERMARK_LIMITS.scale.max,
    ),
    layout: isWatermarkLayout(source.layout)
      ? source.layout
      : DEFAULT_WATERMARK_CONFIG.layout,
    color: isWatermarkColor(source.color)
      ? source.color
      : DEFAULT_WATERMARK_CONFIG.color,
  }
}

export function validateWatermarkConfig(
  input: unknown,
  options: { requireText?: boolean } = {},
): WatermarkConfig {
  const config = normalizeWatermarkConfig(input)
  if (options.requireText !== false && config.text.length === 0) {
    throw new WatermarkError(
      'EMPTY_TEXT',
      'Teks watermark wajib diisi sebelum diterapkan.',
    )
  }
  return config
}

function assertDimensions(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new WatermarkError(
      'INVALID_DIMENSIONS',
      'Dimensi gambar untuk watermark tidak valid.',
    )
  }
  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) {
    throw new WatermarkError(
      'INVALID_DIMENSIONS',
      `Dimensi gambar melebihi batas ${MAX_IMAGE_EDGE} piksel.`,
    )
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new WatermarkError(
      'INVALID_DIMENSIONS',
      'Total piksel gambar melebihi batas aman.',
    )
  }
}

function chooseGrid(
  width: number,
  height: number,
): { columns: number; rows: number } {
  const aspect = width / height
  let bestColumns = 1
  let bestRows = MAX_WATERMARK_TILES
  let bestScore = Number.POSITIVE_INFINITY
  let bestCount = 0

  for (let columns = 1; columns <= MAX_WATERMARK_TILES; columns += 1) {
    const rows = Math.floor(MAX_WATERMARK_TILES / columns)
    if (rows < 1) continue
    const count = columns * rows
    const score = Math.abs(Math.log(columns / rows / aspect))
    if (
      score < bestScore - 1e-9 ||
      (Math.abs(score - bestScore) <= 1e-9 && count > bestCount)
    ) {
      bestColumns = columns
      bestRows = rows
      bestScore = score
      bestCount = count
    }
  }

  return { columns: bestColumns, rows: bestRows }
}

export function computeWatermarkPlacements(
  width: number,
  height: number,
  input: WatermarkConfig | Partial<WatermarkConfig> | null | undefined,
): WatermarkPlacement[] {
  assertDimensions(width, height)
  const config = normalizeWatermarkConfig(input)
  const base = Math.min(width, height)

  if (config.layout === 'center') {
    return [
      {
        x: width / 2,
        y: height / 2,
        fontSize: Math.max(1, base * 0.085 * config.scale),
        maxWidth: Math.max(1, base * 0.85),
        rotationDeg: config.angleDeg,
      },
    ]
  }

  const { columns, rows } = chooseGrid(width, height)
  const cellWidth = width / columns
  const cellHeight = height / rows
  const fontSize = Math.max(1, base * 0.038 * config.scale)
  const maxWidth = Math.max(1, Math.min(cellWidth * 0.9, width * 0.9))
  const placements: WatermarkPlacement[] = []

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      placements.push({
        x: (column + 0.5) * cellWidth,
        y: (row + 0.5) * cellHeight,
        fontSize,
        maxWidth,
        rotationDeg: config.angleDeg,
      })
    }
  }

  return placements
}
