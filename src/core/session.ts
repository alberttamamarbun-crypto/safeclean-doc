export interface RedactionBox {
  x: number
  y: number
  w: number
  h: number
}

export type PageSourceType = 'camera' | 'image' | 'pdf'

export type PageRotation = 0 | 90 | 180 | 270

export type ExportPreset = 'original' | '200KB' | '500KB' | '1MB'

export const MAX_SESSION_PAGES = 20
export const MAX_SESSION_TOTAL_BYTES = 80 * 1024 * 1024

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
  watermarkApplied?: boolean
  ocrText?: string
}

export interface DocumentSession {
  id: string
  pages: ScannedPage[]
  exportPreset: ExportPreset
  watermarkConfig: unknown
  lastFilter?: string
  createdAt: number
}

export type PageMoveDirection = 'up' | 'down'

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
    exportPreset: 'original',
    watermarkConfig: null,
    lastFilter: 'original',
    createdAt: now,
  }
}

export function isPageRedacted(page: ScannedPage): boolean {
  return page.redactions.length > 0
}

export function isPageWatermarked(page: ScannedPage): boolean {
  return page.watermarkApplied === true
}

export function isPageLocked(page: ScannedPage): boolean {
  return isPageRedacted(page) || isPageWatermarked(page)
}

export function getSessionTotalBytes(session: DocumentSession): number {
  let total = 0
  for (const page of session.pages) {
    const size = page.blob?.size ?? 0
    if (Number.isFinite(size) && size > 0) {
      total += size
    }
  }
  return total
}

export function canAddPageToSession(
  session: DocumentSession,
  nextBytes: number,
): boolean {
  if (session.pages.length >= MAX_SESSION_PAGES) return false
  if (!Number.isFinite(nextBytes) || nextBytes < 0) return false
  return getSessionTotalBytes(session) + nextBytes <= MAX_SESSION_TOTAL_BYTES
}

export function movePageInSession(
  session: DocumentSession,
  pageId: string,
  direction: PageMoveDirection,
): boolean {
  const index = session.pages.findIndex((page) => page.id === pageId)
  if (index < 0) return false
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= session.pages.length) return false
  const current = session.pages[index]
  const target = session.pages[targetIndex]
  session.pages[index] = target
  session.pages[targetIndex] = current
  return true
}

export function removePageFromSession(
  session: DocumentSession,
  pageId: string,
): ScannedPage | null {
  const index = session.pages.findIndex((page) => page.id === pageId)
  if (index < 0) return null
  const [removed] = session.pages.splice(index, 1)
  return removed ?? null
}

export function clearPageOcrText(page: ScannedPage): void {
  delete page.ocrText
}

export function clearSessionOcrText(session: DocumentSession): void {
  for (const page of session.pages) {
    clearPageOcrText(page)
  }
}
