import { drawOrientedImage } from '../core/documentScan.ts'
import {
  clampUnit,
  cloneQuad,
  createFullQuad,
  getQuadPoints,
  isValidQuad,
  rotateQuadClockwise,
  rotateRotationClockwise,
  rotatedDimensions,
  type NormalizedPoint,
  type NormalizedQuad,
  type RotationDegrees,
} from '../core/quadGeometry.ts'

export interface CornerEditorApplyPayload {
  quad: NormalizedQuad
  rotation: RotationDegrees
}

export interface CornerEditorOptions {
  blob: Blob
  initialQuad: NormalizedQuad
  onApply: (payload: CornerEditorApplyPayload) => void | Promise<void>
  onCancel: () => void
}

export interface CornerEditorController {
  root: HTMLElement
  destroy: () => void
  getQuad: () => NormalizedQuad
  getRotation: () => RotationDegrees
}

type CornerKey = keyof NormalizedQuad

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const CORNER_KEYS: readonly CornerKey[] = [
  'topLeft',
  'topRight',
  'bottomRight',
  'bottomLeft',
]
const CORNER_LABELS: Record<CornerKey, string> = {
  topLeft: 'Sudut kiri atas',
  topRight: 'Sudut kanan atas',
  bottomRight: 'Sudut kanan bawah',
  bottomLeft: 'Sudut kiri bawah',
}
const SAFE_PADDING_X = 22
const SAFE_PADDING_Y = 24
const MAX_EDITOR_CANVAS_EDGE = 1400

function createButton(label: string, className: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.textContent = label
  return button
}

function safeReleasePointerCapture(
  handle: HTMLButtonElement,
  pointerId: number,
): void {
  try {
    if (handle.hasPointerCapture(pointerId)) {
      handle.releasePointerCapture(pointerId)
    }
  } catch {
    return
  }
}

export async function createCornerEditorController(
  options: CornerEditorOptions,
): Promise<CornerEditorController> {
  let previewUrl: string
  try {
    previewUrl = URL.createObjectURL(options.blob)
  } catch {
    throw new Error('Gambar tidak dapat ditampilkan di editor.')
  }

  const image = new Image()
  image.decoding = 'async'
  image.src = previewUrl

  try {
    await image.decode()
  } catch {
    image.removeAttribute('src')
    URL.revokeObjectURL(previewUrl)
    throw new Error('Gambar tidak dapat ditampilkan di editor.')
  }

  const sourceWidth = image.naturalWidth
  const sourceHeight = image.naturalHeight
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    image.removeAttribute('src')
    URL.revokeObjectURL(previewUrl)
    throw new Error('Dimensi gambar tidak valid untuk editor sudut.')
  }

  const root = document.createElement('section')
  root.className = 'card corner-editor'
  root.setAttribute('aria-label', 'Koreksi sudut dokumen')

  const title = document.createElement('h2')
  title.className = 'card-title'
  title.textContent = 'Koreksi Sudut Dokumen'

  const note = document.createElement('p')
  note.className = 'corner-note'
  note.textContent =
    'Geser keempat titik ke sudut dokumen. Gunakan tombol Putar 90° bila dokumen miring.'

  const shell = document.createElement('div')
  shell.className = 'corner-stage-shell'
  shell.style.padding = `${SAFE_PADDING_Y}px ${SAFE_PADDING_X}px`

  const stage = document.createElement('div')
  stage.className = 'corner-stage'

  const stageCanvas = document.createElement('canvas')
  stageCanvas.className = 'corner-stage-canvas'
  stageCanvas.setAttribute('aria-hidden', 'true')

  const contextCandidate = stageCanvas.getContext('2d')
  if (!contextCandidate) {
    image.removeAttribute('src')
    URL.revokeObjectURL(previewUrl)
    throw new Error('Kanvas editor tidak tersedia di browser ini.')
  }
  const stageContext: CanvasRenderingContext2D = contextCandidate

  const overlay = document.createElementNS(SVG_NAMESPACE, 'svg')
  overlay.setAttribute('class', 'corner-overlay')
  overlay.setAttribute('viewBox', '0 0 1000 1000')
  overlay.setAttribute('preserveAspectRatio', 'none')
  overlay.setAttribute('aria-hidden', 'true')

  const polygon = document.createElementNS(SVG_NAMESPACE, 'polygon')
  polygon.setAttribute('class', 'corner-quad')
  polygon.setAttribute('vector-effect', 'non-scaling-stroke')
  overlay.append(polygon)

  stage.append(stageCanvas, overlay)

  const handles = {} as Record<CornerKey, HTMLButtonElement>
  for (const key of CORNER_KEYS) {
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = 'corner-handle'
    handle.setAttribute('aria-label', CORNER_LABELS[key])
    handle.dataset.corner = key
    stage.append(handle)
    handles[key] = handle
  }

  shell.append(stage)

  const toolbar = document.createElement('div')
  toolbar.className = 'corner-toolbar'
  const rotateButton = createButton('Putar 90°', 'button secondary')
  const fullButton = createButton('Gunakan Penuh', 'button secondary')
  const applyButton = createButton('Terapkan Crop', 'button primary')
  const cancelButton = createButton('Batal', 'button secondary')
  toolbar.append(rotateButton, fullButton, applyButton, cancelButton)

  root.append(title, note, shell, toolbar)

  const listeners = new AbortController()
  const signal = listeners.signal
  let destroyed = false
  let applying = false
  let rotation: RotationDegrees = 0
  let quad: NormalizedQuad = isValidQuad(options.initialQuad)
    ? cloneQuad(options.initialQuad)
    : createFullQuad()
  let activePointerId: number | null = null
  let activeCorner: CornerKey | null = null
  let activeHandle: HTMLButtonElement | null = null

  function endPointer(pointerId?: number): void {
    if (pointerId !== undefined && activePointerId !== pointerId) return
    const handle = activeHandle
    const id = activePointerId
    activePointerId = null
    activeCorner = null
    activeHandle = null
    if (handle && id !== null) {
      safeReleasePointerCapture(handle, id)
    }
  }

  function updateOverlay(): void {
    for (const key of CORNER_KEYS) {
      const point = quad[key]
      handles[key].style.left = `${point.x * 100}%`
      handles[key].style.top = `${point.y * 100}%`
    }

    const points = getQuadPoints(quad)
    polygon.setAttribute(
      'points',
      points
        .map((point) => `${(point.x * 1000).toFixed(2)},${(point.y * 1000).toFixed(2)}`)
        .join(' '),
    )
  }

  function updateControls(): void {
    const valid = isValidQuad(quad)
    applyButton.disabled = applying || !valid
    rotateButton.disabled = applying
    fullButton.disabled = applying
    cancelButton.disabled = applying
    applyButton.textContent = applying ? 'Memproses...' : 'Terapkan Crop'
    for (const key of CORNER_KEYS) {
      handles[key].disabled = applying
    }
  }

  function syncQuadUi(): void {
    updateOverlay()
    updateControls()
  }

  function layoutStage(): void {
    if (destroyed) return
    const shellWidth = shell.clientWidth
    const availableWidth = Math.max(80, shellWidth - SAFE_PADDING_X * 2)
    const availableHeight = Math.max(
      100,
      Math.min(window.innerHeight * 0.58, 640),
    )
    const oriented = rotatedDimensions(
      { width: sourceWidth, height: sourceHeight },
      rotation,
    )
    const aspect = oriented.width / oriented.height
    let width = availableWidth
    let height = width / aspect
    if (height > availableHeight) {
      height = availableHeight
      width = height * aspect
    }

    stage.style.width = `${Math.max(1, Math.round(width))}px`
    stage.style.height = `${Math.max(1, Math.round(height))}px`
  }

  function renderStageCanvas(): void {
    const oriented = rotatedDimensions(
      { width: sourceWidth, height: sourceHeight },
      rotation,
    )
    const renderScale = Math.min(
      1,
      MAX_EDITOR_CANVAS_EDGE / Math.max(oriented.width, oriented.height),
    )
    stageCanvas.width = Math.max(1, Math.round(oriented.width * renderScale))
    stageCanvas.height = Math.max(1, Math.round(oriented.height * renderScale))
    drawOrientedImage(
      stageContext,
      image,
      rotation,
      stageCanvas.width,
      stageCanvas.height,
    )
    layoutStage()
    syncQuadUi()
  }

  function updateCornerFromPointer(key: CornerKey, event: PointerEvent): void {
    const rect = stage.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const point: NormalizedPoint = {
      x: clampUnit((event.clientX - rect.left) / rect.width),
      y: clampUnit((event.clientY - rect.top) / rect.height),
    }
    quad = { ...quad, [key]: point }
    syncQuadUi()
  }

  for (const key of CORNER_KEYS) {
    const handle = handles[key]

    handle.addEventListener(
      'pointerdown',
      (event) => {
        if (destroyed || applying || activePointerId !== null) return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        event.preventDefault()
        activePointerId = event.pointerId
        activeCorner = key
        activeHandle = handle
        try {
          handle.setPointerCapture(event.pointerId)
        } catch {
          activePointerId = null
          activeCorner = null
          activeHandle = null
        }
        if (activePointerId !== null) {
          updateCornerFromPointer(key, event)
        }
      },
      { signal },
    )

    handle.addEventListener(
      'pointermove',
      (event) => {
        if (
          destroyed ||
          activePointerId !== event.pointerId ||
          activeCorner !== key
        ) {
          return
        }
        event.preventDefault()
        updateCornerFromPointer(key, event)
      },
      { signal },
    )

    const finishPointer = (event: PointerEvent): void => {
      if (activePointerId !== event.pointerId) return
      endPointer(event.pointerId)
    }

    handle.addEventListener('pointerup', finishPointer, { signal })
    handle.addEventListener('pointercancel', finishPointer, { signal })
    handle.addEventListener(
      'lostpointercapture',
      (event) => {
        if (activePointerId === event.pointerId) {
          activePointerId = null
          activeCorner = null
          activeHandle = null
        }
      },
      { signal },
    )
  }

  rotateButton.addEventListener(
    'click',
    () => {
      if (destroyed || applying) return
      rotation = rotateRotationClockwise(rotation)
      quad = rotateQuadClockwise(quad)
      renderStageCanvas()
    },
    { signal },
  )

  fullButton.addEventListener(
    'click',
    () => {
      if (destroyed || applying) return
      quad = createFullQuad()
      syncQuadUi()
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
      if (destroyed || applying || !isValidQuad(quad)) return
      applying = true
      updateControls()
      void (async () => {
        try {
          await options.onApply({ quad: cloneQuad(quad), rotation })
        } catch {
          return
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

  try {
    renderStageCanvas()
  } catch {
    resizeObserver?.disconnect()
    listeners.abort()
    stageCanvas.width = 0
    stageCanvas.height = 0
    image.removeAttribute('src')
    URL.revokeObjectURL(previewUrl)
    root.remove()
    throw new Error('Editor sudut gagal menampilkan gambar.')
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    endPointer()
    resizeObserver?.disconnect()
    listeners.abort()
    stageCanvas.width = 0
    stageCanvas.height = 0
    image.removeAttribute('src')
    URL.revokeObjectURL(previewUrl)
    root.remove()
  }

  return {
    root,
    destroy,
    getQuad: () => cloneQuad(quad),
    getRotation: () => rotation,
  }
}
