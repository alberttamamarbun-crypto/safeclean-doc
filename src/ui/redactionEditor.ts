import {
  MAX_REDACTION_REGIONS,
  createRedactionRegion,
  type RedactionPoint,
  type RedactionRegion,
} from '../core/redaction.ts'

export interface RedactionEditorOptions {
  blob: Blob
  onApply: (regions: RedactionRegion[]) => void | Promise<void>
  onSkip: () => void
  onCancel: () => void
}

export interface RedactionEditorController {
  root: HTMLElement
  destroy: () => void
  getRegions: () => RedactionRegion[]
}

type DrawingState = {
  pointerId: number
  start: RedactionPoint
  draft: SVGRectElement
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const SHELL_PADDING = 8
const DEFAULT_FEEDBACK =
  'Belum ada area sensor. Seret pada gambar untuk menandai bagian sensitif.'

function createButton(
  label: string,
  className: string,
): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.textContent = label
  return button
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function safeReleasePointerCapture(
  element: Element,
  pointerId: number,
): void {
  try {
    if (element.hasPointerCapture(pointerId)) {
      element.releasePointerCapture(pointerId)
    }
  } catch {
    return
  }
}

function createSvgRect(className: string): SVGRectElement {
  const rect = document.createElementNS(SVG_NAMESPACE, 'rect')
  rect.setAttribute('class', className)
  rect.setAttribute('vector-effect', 'non-scaling-stroke')
  return rect
}

function setRectGeometry(
  rect: SVGRectElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  rect.setAttribute('x', String(x))
  rect.setAttribute('y', String(y))
  rect.setAttribute('width', String(width))
  rect.setAttribute('height', String(height))
}

export async function createRedactionEditorController(
  options: RedactionEditorOptions,
): Promise<RedactionEditorController> {
  let previewUrl: string
  try {
    previewUrl = URL.createObjectURL(options.blob)
  } catch {
    throw new Error('Gambar tidak dapat ditampilkan di editor sensor.')
  }

  const image = new Image()
  image.decoding = 'async'
  image.alt = 'Pratinjau gambar untuk sensor area sensitif'
  image.src = previewUrl

  const releaseImage = (): void => {
    image.removeAttribute('src')
    URL.revokeObjectURL(previewUrl)
  }

  try {
    await image.decode()
  } catch {
    releaseImage()
    throw new Error('Gambar tidak dapat ditampilkan di editor sensor.')
  }

  const sourceWidth = image.naturalWidth
  const sourceHeight = image.naturalHeight
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    releaseImage()
    throw new Error('Dimensi gambar tidak valid untuk editor sensor.')
  }

  const root = document.createElement('section')
  root.className = 'card redaction-editor'
  root.setAttribute('aria-label', 'Sensor area sensitif')

  const title = document.createElement('h2')
  title.className = 'card-title'
  title.textContent = 'Sensor Area Sensitif'

  const note = document.createElement('p')
  note.className = 'redaction-note'
  note.textContent =
    'Seret pada gambar untuk membuat kotak sensor hitam permanen. Sensor tidak dapat dibatalkan setelah diterapkan dan mengunci filter serta potongan halaman.'

  const shell = document.createElement('div')
  shell.className = 'redaction-stage-shell'

  const stage = document.createElement('div')
  stage.className = 'redaction-stage'
  stage.style.aspectRatio = `${sourceWidth} / ${sourceHeight}`

  image.className = 'redaction-image'

  const overlay = document.createElementNS(SVG_NAMESPACE, 'svg')
  overlay.setAttribute('class', 'redaction-overlay')
  overlay.setAttribute('viewBox', '0 0 1 1')
  overlay.setAttribute('preserveAspectRatio', 'none')
  overlay.setAttribute('aria-hidden', 'true')

  const regionsLayer = document.createElementNS(SVG_NAMESPACE, 'g')
  regionsLayer.setAttribute('class', 'redaction-regions')
  overlay.append(regionsLayer)

  stage.append(image, overlay)
  shell.append(stage)

  const toolbar = document.createElement('div')
  toolbar.className = 'redaction-toolbar'

  const undoButton = createButton('Undo', 'button secondary')
  undoButton.setAttribute('aria-label', 'Batalkan area sensor terakhir')
  const clearButton = createButton('Hapus Semua', 'button secondary')
  const skipButton = createButton('Lewati', 'button secondary')
  skipButton.setAttribute('aria-label', 'Lewati sensor dan simpan halaman')
  const cancelButton = createButton('Batal', 'button secondary')
  const applyButton = createButton(
    'Terapkan Sensor Permanen',
    'button primary redaction-apply',
  )
  toolbar.append(
    undoButton,
    clearButton,
    skipButton,
    cancelButton,
    applyButton,
  )

  const feedback = document.createElement('p')
  feedback.className = 'redaction-feedback'
  feedback.setAttribute('role', 'status')
  feedback.setAttribute('aria-live', 'polite')
  feedback.textContent = DEFAULT_FEEDBACK

  root.append(title, note, shell, toolbar, feedback)

  const listeners = new AbortController()
  const signal = listeners.signal
  let destroyed = false
  let applying = false
  let regions: RedactionRegion[] = []
  let drawing: DrawingState | null = null

  function updateFeedback(message?: string): void {
    if (message) {
      feedback.textContent = message
      return
    }
    feedback.textContent =
      regions.length === 0
        ? DEFAULT_FEEDBACK
        : `${regions.length} area sensor ditandai. Tekan "Terapkan Sensor Permanen" untuk menyimpan hasil.`
  }

  function updateControls(): void {
    const hasRegions = regions.length > 0
    undoButton.disabled = applying || !hasRegions
    clearButton.disabled = applying || !hasRegions
    skipButton.disabled = applying
    cancelButton.disabled = applying
    applyButton.disabled = applying || !hasRegions
    applyButton.textContent = applying
      ? 'Memproses...'
      : 'Terapkan Sensor Permanen'
    root.setAttribute('aria-busy', String(applying))
  }

  function renderRegions(): void {
    regionsLayer.replaceChildren()
    for (const region of regions) {
      const rect = createSvgRect('redaction-box')
      setRectGeometry(
        rect,
        region.x,
        region.y,
        region.width,
        region.height,
      )
      regionsLayer.append(rect)
    }
  }

  function layoutStage(): void {
    if (destroyed) return
    const shellWidth = shell.clientWidth
    const availableWidth = Math.max(80, shellWidth - SHELL_PADDING * 2)
    const availableHeight = Math.max(
      100,
      Math.min(window.innerHeight * 0.58, 640),
    )
    const aspect = sourceWidth / sourceHeight
    let width = availableWidth
    let height = width / aspect
    if (height > availableHeight) {
      height = availableHeight
      width = height * aspect
    }

    stage.style.aspectRatio = `${sourceWidth} / ${sourceHeight}`
    stage.style.width = `${Math.max(1, Math.round(width))}px`
    stage.style.height = `${Math.max(1, Math.round(height))}px`
  }

  function eventToPoint(event: PointerEvent): RedactionPoint | null {
    const rect = stage.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    }
  }

  function removeDraft(): void {
    drawing?.draft.remove()
  }

  function cancelDrawing(pointerId?: number): void {
    if (!drawing) return
    if (pointerId !== undefined && drawing.pointerId !== pointerId) return
    const current = drawing
    drawing = null
    current.draft.remove()
    safeReleasePointerCapture(overlay, current.pointerId)
  }

  function updateDraft(end: RedactionPoint): void {
    if (!drawing) return
    const left = Math.min(drawing.start.x, end.x)
    const top = Math.min(drawing.start.y, end.y)
    const width = Math.abs(end.x - drawing.start.x)
    const height = Math.abs(end.y - drawing.start.y)
    setRectGeometry(drawing.draft, left, top, width, height)
  }

  function commitDrawing(pointerId: number, end: RedactionPoint): void {
    if (!drawing || drawing.pointerId !== pointerId) return
    const start = drawing.start
    const current = drawing
    drawing = null
    current.draft.remove()
    safeReleasePointerCapture(overlay, pointerId)

    const region = createRedactionRegion(start, end)
    if (!region) return
    if (regions.length >= MAX_REDACTION_REGIONS) {
      updateFeedback(
        `Jumlah area sensor dibatasi ${MAX_REDACTION_REGIONS}. Hapus area lain sebelum menambah.`,
      )
      return
    }

    regions.push(region)
    renderRegions()
    updateFeedback()
    updateControls()
  }

  overlay.addEventListener(
    'pointerdown',
    (event) => {
      if (destroyed || applying || drawing !== null) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (regions.length >= MAX_REDACTION_REGIONS) {
        updateFeedback(
          `Jumlah area sensor dibatasi ${MAX_REDACTION_REGIONS}. Hapus area lain sebelum menambah.`,
        )
        return
      }

      const start = eventToPoint(event)
      if (!start) return
      event.preventDefault()

      const draft = createSvgRect('redaction-box redaction-box-draft')
      setRectGeometry(draft, start.x, start.y, 0, 0)
      overlay.append(draft)
      drawing = {
        pointerId: event.pointerId,
        start,
        draft,
      }

      try {
        overlay.setPointerCapture(event.pointerId)
      } catch {
        cancelDrawing(event.pointerId)
      }
    },
    { signal },
  )

  overlay.addEventListener(
    'pointermove',
    (event) => {
      if (destroyed || !drawing || drawing.pointerId !== event.pointerId) {
        return
      }
      const end = eventToPoint(event)
      if (!end) return
      event.preventDefault()
      updateDraft(end)
    },
    { signal },
  )

  overlay.addEventListener(
    'pointerup',
    (event) => {
      if (destroyed || !drawing || drawing.pointerId !== event.pointerId) {
        return
      }
      const end = eventToPoint(event)
      if (!end) {
        cancelDrawing(event.pointerId)
        return
      }
      event.preventDefault()
      commitDrawing(event.pointerId, end)
    },
    { signal },
  )

  overlay.addEventListener(
    'pointercancel',
    (event) => {
      cancelDrawing(event.pointerId)
    },
    { signal },
  )

  overlay.addEventListener(
    'lostpointercapture',
    (event) => {
      if (drawing && drawing.pointerId === event.pointerId) {
        const current = drawing
        drawing = null
        current.draft.remove()
      }
    },
    { signal },
  )

  undoButton.addEventListener(
    'click',
    () => {
      if (destroyed || applying || regions.length === 0) return
      regions.pop()
      renderRegions()
      updateFeedback()
      updateControls()
    },
    { signal },
  )

  clearButton.addEventListener(
    'click',
    () => {
      if (destroyed || applying || regions.length === 0) return
      cancelDrawing()
      regions = []
      renderRegions()
      updateFeedback()
      updateControls()
    },
    { signal },
  )

  skipButton.addEventListener(
    'click',
    () => {
      if (destroyed || applying) return
      options.onSkip()
    },
    { signal },
  )

  cancelButton.addEventListener(
    'click',
    () => {
      if (destroyed || applying) return
      options.onCancel()
    },
    { signal },
  )

  applyButton.addEventListener(
    'click',
    () => {
      if (destroyed || applying || regions.length === 0) return
      applying = true
      updateControls()
      void (async () => {
        try {
          await options.onApply(regions.map((region) => ({ ...region })))
        } catch {
          if (!destroyed) {
            updateFeedback('Sensor gagal diterapkan. Coba lagi.')
          }
        } finally {
          if (!destroyed) {
            applying = false
            updateControls()
          }
        }
      })()
    },
    { signal },
  )

  window.addEventListener('resize', layoutStage, { signal })
  const resizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          layoutStage()
        })
      : null
  resizeObserver?.observe(shell)

  layoutStage()
  updateControls()
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!destroyed) layoutStage()
    })
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    resizeObserver?.disconnect()
    listeners.abort()
    drawing?.draft.remove()
    if (drawing) {
      safeReleasePointerCapture(overlay, drawing.pointerId)
      drawing = null
    }
    regions = []
    regionsLayer.replaceChildren()
    removeDraft()
    releaseImage()
    root.remove()
  }

  return {
    root,
    destroy,
    getRegions: () => regions.map((region) => ({ ...region })),
  }
}
