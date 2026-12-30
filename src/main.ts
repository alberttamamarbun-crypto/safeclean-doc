import './style.css'
import {
  validateImageBlob,
  type ImageValidationResult,
  type ValidatedImageInfo,
} from './core/imageValidation.ts'
import {
  detectDocumentQuad,
  extractDocumentImage,
} from './core/documentScan.ts'
import { createCameraController } from './ui/camera.ts'
import {
  createCornerEditorController,
  type CornerEditorApplyPayload,
  type CornerEditorController,
} from './ui/cornerEditor.ts'
import { createFileInputButton } from './ui/fileUpload.ts'
import {
  createPreviewController,
  createPreviewMeta,
} from './ui/preview.ts'

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) {
  throw new Error('Elemen #app tidak ditemukan.')
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

app.replaceChildren()

const header = createElement('header', 'app-header')
const title = createElement('h1', 'app-title', 'SafeClean (PrivasiDoc)')
const tagline = createElement(
  'p',
  'app-tagline',
  'Scan dan bersihkan privasi dokumen — semua diproses di perangkat Anda.',
)
header.append(title, tagline)

const main = createElement('main', 'app-main')

const actionsSection = createElement('section', 'card actions-card')
const actionsTitle = createElement('h2', 'card-title', 'Ambil Dokumen')
const actionsRow = createElement('div', 'actions-row')

const startButton = createElement('button', 'button primary', 'Ambil Foto')
startButton.type = 'button'

const cameraPanel = createElement('div', 'camera-panel')
cameraPanel.hidden = true

const video = createElement('video', 'camera-video')
video.setAttribute('aria-label', 'Pratinjau kamera')
video.hidden = true

const cameraControls = createElement('div', 'camera-controls')
const captureButton = createElement('button', 'button primary', 'Jepret')
captureButton.type = 'button'
captureButton.hidden = true

const cancelButton = createElement('button', 'button secondary', 'Batal')
cancelButton.type = 'button'
cancelButton.hidden = true

cameraControls.append(captureButton, cancelButton)
cameraPanel.append(video, cameraControls)

const fallbackPanel = createElement('div', 'fallback-panel')
fallbackPanel.hidden = true

const pilihFile = createFileInputButton({
  label: 'Pilih File',
  onFile: (file) => {
    void handleFile(file)
  },
  onOpen: stopCameraForFilePicker,
})

const fallbackCamera = createFileInputButton({
  label: 'Ambil dari Kamera Perangkat',
  capture: 'environment',
  onFile: (file) => {
    void handleFile(file)
  },
  onOpen: stopCameraForFilePicker,
})

fallbackPanel.append(fallbackCamera.root)
actionsRow.append(startButton, pilihFile.root)
actionsSection.append(actionsTitle, actionsRow, cameraPanel, fallbackPanel)

const status = createElement('p', 'status', 'Belum ada halaman. Ambil foto atau pilih file.')
status.setAttribute('role', 'status')
status.setAttribute('aria-live', 'polite')
status.dataset.kind = 'info'

const editorHost = createElement('div', 'editor-host')

const previewActions = createElement('div', 'preview-actions')
previewActions.hidden = true

const deleteButton = createElement('button', 'button secondary', 'Hapus Pratinjau')
deleteButton.type = 'button'

const resetButton = createElement('button', 'button danger', 'Reset Sesi')
resetButton.type = 'button'

previewActions.append(deleteButton, resetButton)

const preview = createPreviewController({
  onInvalid: (message) => {
    previewActions.hidden = true
    setStatus(message, 'error')
  },
})

const footer = createElement(
  'footer',
  'app-footer',
  'Zero-Upload: file tidak pernah dikirim ke server dan tidak disimpan permanen.',
)

main.append(actionsSection, status, editorHost, preview.root, previewActions, footer)
app.append(header, main)

interface SourcePage {
  blob: Blob
  name: string
  info: ValidatedImageInfo
}

let validationToken = 0
let editor: CornerEditorController | null = null
let sourcePage: SourcePage | null = null

function setStatus(message: string, kind: 'info' | 'error' | 'success'): void {
  status.textContent = message
  status.dataset.kind = kind
}

function setCameraActive(active: boolean): void {
  cameraPanel.hidden = !active
  video.hidden = !active
  captureButton.hidden = !active
  cancelButton.hidden = !active
  startButton.hidden = active
  if (active) {
    fallbackPanel.hidden = true
  }
}

function showFallbackButton(): void {
  fallbackPanel.hidden = false
  fallbackCamera.button.focus()
}

function stopCameraForFilePicker(): void {
  if (camera.isActive()) {
    camera.stop()
  }
  setCameraActive(false)
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

function showPreview(blob: Blob, name: string, info: ValidatedImageInfo): void {
  preview.setPreview(blob, createPreviewMeta(name, info))
  previewActions.hidden = false
}

function disposeEditor(): void {
  const current = editor
  editor = null
  current?.destroy()
  editorHost.replaceChildren()
}

function createCroppedName(originalName: string): string {
  const dot = originalName.lastIndexOf('.')
  const base = dot > 0 ? originalName.slice(0, dot) : originalName
  return `${base || 'dokumen'}-scan.jpg`
}

function handleCancelEditor(token: number): void {
  if (token !== validationToken) return
  validationToken += 1
  disposeEditor()
  const source = sourcePage
  if (source) {
    showPreview(source.blob, source.name, source.info)
    setStatus(
      'Koreksi sudut dibatalkan. Pratinjau gambar asli ditampilkan.',
      'info',
    )
  } else {
    preview.clear()
    previewActions.hidden = true
    setStatus('Koreksi sudut dibatalkan.', 'info')
  }
}

async function handleApplyCrop(
  token: number,
  payload: CornerEditorApplyPayload,
): Promise<void> {
  const source = sourcePage
  if (!source || token !== validationToken) return
  setStatus('Menerapkan koreksi sudut...', 'info')

  try {
    const extracted = await extractDocumentImage(
      source.blob,
      payload.quad,
      payload.rotation,
    )

    if (token !== validationToken || sourcePage !== source) return

    disposeEditor()
    sourcePage = null
    showPreview(
      extracted.blob,
      createCroppedName(source.name),
      extracted.info,
    )
    setStatus(
      `Koreksi sudut selesai (${extracted.info.width}×${extracted.info.height} px).`,
      'success',
    )
  } catch (error) {
    if (token !== validationToken || sourcePage !== source) return
    setStatus(
      getErrorMessage(error, 'Koreksi sudut gagal diproses. Coba lagi.'),
      'error',
    )
  }
}

async function openCornerEditor(
  blob: Blob,
  name: string,
  info: ValidatedImageInfo,
): Promise<void> {
  const token = validationToken
  disposeEditor()
  preview.clear()
  previewActions.hidden = true
  fallbackPanel.hidden = true
  sourcePage = { blob, name, info }
  setStatus('Mendeteksi tepi dokumen...', 'info')

  let detection: Awaited<ReturnType<typeof detectDocumentQuad>>
  try {
    detection = await detectDocumentQuad(blob)
  } catch (error) {
    if (token !== validationToken) return
    showPreview(blob, name, info)
    setStatus(
      getErrorMessage(error, 'Dokumen gagal dideteksi. Coba lagi.'),
      'error',
    )
    return
  }

  if (token !== validationToken) return

  let controller: CornerEditorController
  try {
    controller = await createCornerEditorController({
      blob,
      initialQuad: detection.quad,
      onApply: (payload) => handleApplyCrop(token, payload),
      onCancel: () => {
        handleCancelEditor(token)
      },
    })
  } catch (error) {
    if (token !== validationToken) return
    showPreview(blob, name, info)
    setStatus(
      getErrorMessage(error, 'Editor sudut gagal dibuka. Coba lagi.'),
      'error',
    )
    return
  }

  if (token !== validationToken) {
    controller.destroy()
    return
  }

  editor = controller
  editorHost.append(controller.root)
  setStatus(
    detection.usedFallback
      ? 'Sudut dokumen tidak terdeteksi otomatis. Sesuaikan keempat titik secara manual.'
      : 'Deteksi selesai. Geser keempat sudut bila perlu, lalu terapkan crop.',
    detection.usedFallback ? 'info' : 'success',
  )
}

async function handleFile(file: File): Promise<void> {
  const token = ++validationToken
  setStatus('Memeriksa file...', 'info')

  let result: ImageValidationResult
  try {
    result = await validateImageBlob(file, file.type)
  } catch {
    result = {
      ok: false,
      code: 'INVALID_HEADER',
      message: 'File tidak dapat dibaca.',
    }
  }

  if (token !== validationToken) return

  if (!result.ok) {
    setStatus(result.message, 'error')
    return
  }

  await openCornerEditor(file, file.name, result.info)
}

const camera = createCameraController(video, {
  onError: (_code, message) => {
    setCameraActive(false)
    showFallbackButton()
    setStatus(message, 'error')
  },
  onCapture: async (blob, width, height) => {
    const token = ++validationToken
    const mime = blob.type || 'image/jpeg'
    const name = `kamera-${Date.now()}.jpg`
    const file = new File([blob], name, { type: mime })

    setCameraActive(false)
    setStatus('Memeriksa hasil foto...', 'info')

    let result: ImageValidationResult
    try {
      result = await validateImageBlob(file, mime)
    } catch {
      result = {
        ok: false,
        code: 'INVALID_HEADER',
        message: 'Hasil foto tidak dapat dibaca.',
      }
    }

    if (token !== validationToken) return

    if (!result.ok) {
      setStatus(result.message, 'error')
      return
    }

    const ratioValid = width > 0 && height > 0
    if (!ratioValid) {
      setStatus('Dimensi foto tidak valid.', 'error')
      return
    }

    await openCornerEditor(file, name, result.info)
  },
  onStop: () => {
    setCameraActive(false)
  },
})

startButton.addEventListener('click', async () => {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    showFallbackButton()
    setStatus(
      'Kamera langsung tidak didukung browser ini. Gunakan tombol fallback untuk memilih file.',
      'error',
    )
    return
  }

  startButton.disabled = true
  setStatus('Meminta izin kamera...', 'info')
  const started = await camera.start()
  startButton.disabled = false

  if (started) {
    setCameraActive(true)
    setStatus('Kamera aktif. Posisikan dokumen lalu tekan Jepret.', 'info')
  } else {
    setCameraActive(false)
  }
})

captureButton.addEventListener('click', async () => {
  captureButton.disabled = true
  try {
    await camera.capture()
  } finally {
    captureButton.disabled = false
    setCameraActive(false)
  }
})

cancelButton.addEventListener('click', () => {
  camera.stop()
  setCameraActive(false)
  setStatus('Kamera ditutup. Anda bisa memilih file.', 'info')
})

deleteButton.addEventListener('click', () => {
  validationToken += 1
  disposeEditor()
  sourcePage = null
  preview.clear()
  previewActions.hidden = true
  setStatus('Pratinjau dihapus dari memori.', 'info')
})

resetButton.addEventListener('click', () => {
  validationToken += 1
  disposeEditor()
  sourcePage = null
  camera.stop()
  setCameraActive(false)
  preview.clear()
  previewActions.hidden = true
  fallbackPanel.hidden = true
  setStatus('Sesi direset. Semua pratinjau di memori telah dibersihkan.', 'info')
})

window.addEventListener(
  'pagehide',
  () => {
    validationToken += 1
    disposeEditor()
    sourcePage = null
    camera.dispose()
    preview.dispose()
  },
  { once: true },
)
