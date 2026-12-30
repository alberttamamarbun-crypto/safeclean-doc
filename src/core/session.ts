export interface RedactionBox {
  x: number
  y: number
  w: number
  h: number
}

export type PageSourceType = 'camera' | 'image' | 'pdf'

export type PageRotation = 0 | 90 | 180 | 270

export type ExportPreset = '200KB' | '500KB' | '1MB'

export interface ScannedPage {
  id: string
  sourceType: PageSourceType
  originalMeta: Record<string, string>
  blob: Blob
  width: number
  height: number
  rotation: PageRotation
  filter: string
  redactions: RedactionBox[]
  ocrText?: string
}

export interface DocumentSession {
  id: string
  pages: ScannedPage[]
  exportPreset: ExportPreset
  watermarkConfig: unknown
  createdAt: number
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export function normalizeRedactionBox(box: RedactionBox): RedactionBox {
  const left = clamp01(box.x)
  const top = clamp01(box.y)
  const right = box.w <= 0 ? left : clamp01(box.x + box.w)
  const bottom = box.h <= 0 ? top : clamp01(box.y + box.h)
  return {
    x: left,
    y: top,
    w: Math.max(0, right - left),
    h: Math.max(0, bottom - top),
  }
}

export function createDocumentSession(id: string, now = Date.now()): DocumentSession {
  return {
    id,
    pages: [],
    exportPreset: '500KB',
    watermarkConfig: null,
    createdAt: now,
  }
}
