import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  type ValidatedImageInfo,
} from '../core/imageValidation.ts'

export interface PreviewController {
  root: HTMLElement
  setPreview: (blob: Blob, info: PreviewMeta) => void
  clear: () => void
  dispose: () => void
  hasPreview: () => boolean
}

export interface PreviewMeta {
  name: string
  type: string
  width: number
  height: number
  bytes: number
}

export interface PreviewOptions {
  onInvalid?: (message: string) => void
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export function createPreviewController(
  options: PreviewOptions = {},
): PreviewController {
  const root = document.createElement('section')
  root.className = 'preview-card'
  root.hidden = true

  const heading = document.createElement('h2')
  heading.textContent = 'Pratinjau Halaman'

  const figure = document.createElement('figure')
  figure.className = 'preview-figure'

  const image = document.createElement('img')
  image.className = 'preview-image'
  image.alt = 'Pratinjau halaman dokumen'
  image.decoding = 'async'
  image.hidden = true

  const caption = document.createElement('figcaption')
  caption.className = 'preview-caption'

  const nameLine = document.createElement('div')
  nameLine.className = 'preview-name'

  const metaLine = document.createElement('div')
  metaLine.className = 'preview-meta'

  caption.append(nameLine, metaLine)
  figure.append(image, caption)
  root.append(heading, figure)

  let currentUrl: string | null = null
  let currentOnLoad: (() => void) | null = null
  let currentOnError: (() => void) | null = null

  function detachListeners(): void {
    if (currentOnLoad) {
      image.removeEventListener('load', currentOnLoad)
      currentOnLoad = null
    }
    if (currentOnError) {
      image.removeEventListener('error', currentOnError)
      currentOnError = null
    }
  }

  function revokeCurrentUrl(): void {
    if (currentUrl !== null) {
      URL.revokeObjectURL(currentUrl)
      currentUrl = null
    }
  }

  function clear(): void {
    detachListeners()
    revokeCurrentUrl()
    image.removeAttribute('src')
    image.hidden = true
    nameLine.textContent = ''
    metaLine.textContent = ''
    root.hidden = true
  }

  function setPreview(blob: Blob, meta: PreviewMeta): void {
    clear()

    const url = URL.createObjectURL(blob)
    currentUrl = url

    const onLoad = (): void => {
      if (currentUrl !== url) return
      const width = image.naturalWidth
      const height = image.naturalHeight
      const invalid =
        width <= 0 ||
        height <= 0 ||
        width > MAX_IMAGE_EDGE ||
        height > MAX_IMAGE_EDGE ||
        width * height > MAX_IMAGE_PIXELS

      if (invalid) {
        clear()
        options.onInvalid?.(
          'Gambar tidak dapat ditampilkan karena dimensi atau isinya tidak valid.',
        )
        return
      }

      image.hidden = false
    }

    const onError = (): void => {
      if (currentUrl !== url) return
      clear()
      options.onInvalid?.(
        'Gambar gagal dibaca. File mungkin rusak atau tidak didukung.',
      )
    }

    image.addEventListener('load', onLoad)
    image.addEventListener('error', onError)
    currentOnLoad = onLoad
    currentOnError = onError

    nameLine.textContent = meta.name
    metaLine.textContent = `${meta.type} · ${meta.width}×${meta.height} px · ${formatFileSize(meta.bytes)}`
    root.hidden = false
    image.src = url
  }

  function dispose(): void {
    clear()
  }

  return {
    root,
    setPreview,
    clear,
    dispose,
    hasPreview: () => currentUrl !== null && !image.hidden,
  }
}

export function createPreviewMeta(
  name: string,
  info: ValidatedImageInfo,
): PreviewMeta {
  return {
    name,
    type: info.mime,
    width: info.width,
    height: info.height,
    bytes: info.bytes,
  }
}
