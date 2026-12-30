import './style.css'
import {
  validateImageBlob,
  type ImageValidationResult,
} from './core/imageValidation.ts'
import { createCameraController } from './ui/camera.ts'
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

main.append(actionsSection, status, preview.root, previewActions, footer)
app.append(header, main)

let validationToken = 0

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

function applyValidatedImage(
  blob: Blob,
  name: string,
  result: Extract<ImageValidationResult, { ok: true }>,
): void {
  preview.setPreview(blob, createPreviewMeta(name, result.info))
  previewActions.hidden = false
  setStatus(
    `Halaman siap (${result.info.width}×${result.info.height} px).`,
    'success',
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

  applyValidatedImage(file, file.name, result)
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

    applyValidatedImage(file, name, result)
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
  preview.clear()
  previewActions.hidden = true
  setStatus('Pratinjau dihapus dari memori.', 'info')
})

resetButton.addEventListener('click', () => {
  validationToken += 1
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
    camera.dispose()
    preview.dispose()
  },
  { once: true },
)
