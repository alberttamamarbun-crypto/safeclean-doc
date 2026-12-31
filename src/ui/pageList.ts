import {
  MAX_SESSION_PAGES,
  isPageLocked,
  isPageRedacted,
  isPageWatermarked,
  type PageMoveDirection,
  type ScannedPage,
} from '../core/session.ts'
import { ALLOWED_IMAGE_MIMES } from '../core/imageValidation.ts'

export interface PageListOptions {
  onAddPhoto: () => void
  onAddImageFile: (file: File) => void
  onImportPdfFile: (file: File) => void
  onBeforeFilePicker?: () => void
  onSelectPage: (pageId: string) => void
  onMovePage: (pageId: string, direction: PageMoveDirection) => void
  onDeletePage: (pageId: string) => void
  onExportPdf: () => void
}

export interface PageListController {
  root: HTMLElement
  update: (pages: readonly ScannedPage[], selectedPageId: string | null) => void
  setDisabled: (disabled: boolean) => void
  setExporting: (exporting: boolean) => void
  destroy: () => void
}

interface ListControl {
  button: HTMLButtonElement
  baseDisabled: boolean
}

const IMAGE_ACCEPT = ALLOWED_IMAGE_MIMES.join(',')
const PDF_ACCEPT = 'application/pdf,.pdf'

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function getFormatLabel(blob: Blob): string {
  const mime = blob.type.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mime === 'image/png') return 'PNG'
  if (mime === 'image/jpeg') return 'JPG'
  if (mime === 'image/webp') return 'WebP'
  return 'Gambar'
}

function createTextElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function createActionButton(
  label: string,
  className: string,
): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.textContent = label
  return button
}

export function createPageListController(
  options: PageListOptions,
): PageListController {
  const root = document.createElement('section')
  root.className = 'card page-list-card'
  root.hidden = true
  root.setAttribute('aria-label', 'Daftar halaman dokumen')

  const header = document.createElement('div')
  header.className = 'page-list-header'

  const heading = createTextElement('h2', 'card-title', 'Daftar Halaman')
  const count = createTextElement('span', 'page-list-count', '0/20')
  const titleRow = document.createElement('div')
  titleRow.className = 'page-list-title-row'
  titleRow.append(heading, count)

  const addButton = createActionButton(
    '+ Tambah Halaman',
    'button primary page-add-button',
  )
  addButton.setAttribute('aria-expanded', 'false')
  addButton.setAttribute('aria-controls', 'page-add-panel')
  header.append(titleRow, addButton)

  const addPanel = document.createElement('div')
  addPanel.id = 'page-add-panel'
  addPanel.className = 'page-add-panel'
  addPanel.hidden = true

  const addPhotoButton = createActionButton(
    'Ambil Foto',
    'button secondary page-add-action',
  )
  const addImageButton = createActionButton(
    'Pilih File',
    'button secondary page-add-action',
  )
  const importPdfButton = createActionButton(
    'Impor PDF',
    'button secondary page-add-action',
  )
  const addActionRow = document.createElement('div')
  addActionRow.className = 'page-add-actions'
  addActionRow.append(addPhotoButton, addImageButton, importPdfButton)

  const imageInput = document.createElement('input')
  imageInput.type = 'file'
  imageInput.accept = IMAGE_ACCEPT
  imageInput.hidden = true

  const pdfInput = document.createElement('input')
  pdfInput.type = 'file'
  pdfInput.accept = PDF_ACCEPT
  pdfInput.hidden = true

  addPanel.append(addActionRow, imageInput, pdfInput)

  const list = document.createElement('div')
  list.className = 'page-list'

  const footer = document.createElement('div')
  footer.className = 'page-list-footer'
  const exportButton = createActionButton(
    'Ekspor PDF',
    'button primary page-export-button',
  )
  footer.append(exportButton)

  root.append(header, addPanel, list, footer)

  const listeners = new AbortController()
  const thumbnailUrls: string[] = []
  let listControls: ListControl[] = []
  let pageCount = 0
  let idleDisabled = false
  let exporting = false

  function revokeThumbnails(): void {
    for (const url of thumbnailUrls) {
      URL.revokeObjectURL(url)
    }
    thumbnailUrls.length = 0
  }

  function applyDisabledState(): void {
    const atLimit = pageCount >= MAX_SESSION_PAGES
    addButton.disabled = idleDisabled || atLimit
    addPhotoButton.disabled = idleDisabled || atLimit
    addImageButton.disabled = idleDisabled || atLimit
    importPdfButton.disabled = idleDisabled || atLimit
    imageInput.disabled = idleDisabled || atLimit
    pdfInput.disabled = idleDisabled || atLimit
    exportButton.disabled = idleDisabled || exporting || pageCount === 0

    for (const control of listControls) {
      control.button.disabled = idleDisabled || control.baseDisabled
    }
  }

  function hideAddPanel(): void {
    addPanel.hidden = true
    addButton.setAttribute('aria-expanded', 'false')
  }

  function showAddPanel(): void {
    if (addButton.disabled) return
    addPanel.hidden = !addPanel.hidden
    addButton.setAttribute('aria-expanded', String(!addPanel.hidden))
  }

  addButton.addEventListener(
    'click',
    () => {
      showAddPanel()
    },
    { signal: listeners.signal },
  )

  addPhotoButton.addEventListener(
    'click',
    () => {
      if (addPhotoButton.disabled) return
      hideAddPanel()
      options.onAddPhoto()
    },
    { signal: listeners.signal },
  )

  addImageButton.addEventListener(
    'click',
    () => {
      if (addImageButton.disabled) return
      options.onBeforeFilePicker?.()
      imageInput.click()
    },
    { signal: listeners.signal },
  )

  importPdfButton.addEventListener(
    'click',
    () => {
      if (importPdfButton.disabled) return
      options.onBeforeFilePicker?.()
      pdfInput.click()
    },
    { signal: listeners.signal },
  )

  imageInput.addEventListener(
    'change',
    () => {
      const file = imageInput.files?.[0]
      imageInput.value = ''
      if (!file) return
      hideAddPanel()
      options.onAddImageFile(file)
    },
    { signal: listeners.signal },
  )

  pdfInput.addEventListener(
    'change',
    () => {
      const file = pdfInput.files?.[0]
      pdfInput.value = ''
      if (!file) return
      hideAddPanel()
      options.onImportPdfFile(file)
    },
    { signal: listeners.signal },
  )

  exportButton.addEventListener(
    'click',
    () => {
      if (exportButton.disabled) return
      options.onExportPdf()
    },
    { signal: listeners.signal },
  )

  function createBadge(label: string, className: string): HTMLSpanElement {
    return createTextElement('span', `page-badge ${className}`, label)
  }

  function createThumbnail(page: ScannedPage, pageNumber: number): HTMLElement {
    const shell = document.createElement('div')
    shell.className = 'page-thumb-shell'
    try {
      const url = URL.createObjectURL(page.blob)
      thumbnailUrls.push(url)
      const image = document.createElement('img')
      image.className = 'page-thumb'
      image.src = url
      image.alt = `Thumbnail halaman ${pageNumber}`
      image.loading = 'lazy'
      image.decoding = 'async'
      shell.append(image)
    } catch {
      shell.append(createTextElement('span', 'page-thumb-fallback', 'Foto'))
    }
    return shell
  }

  function renderList(
    pages: readonly ScannedPage[],
    selectedPageId: string | null,
  ): void {
    revokeThumbnails()
    list.replaceChildren()
    listControls = []

    pages.forEach((page, index) => {
      const pageNumber = index + 1
      const selected = page.id === selectedPageId
      const item = document.createElement('article')
      item.className = 'page-item'
      if (selected) item.classList.add('page-item-selected')

      const selectButton = createActionButton(
        '',
        'button secondary page-select',
      )
      selectButton.setAttribute(
        'aria-label',
        `Pilih halaman ${pageNumber}`,
      )
      if (selected) {
        selectButton.setAttribute('aria-current', 'true')
      }

      const info = document.createElement('div')
      info.className = 'page-info'

      const title = createTextElement(
        'span',
        'page-item-title',
        `Halaman ${pageNumber}`,
      )
      const meta = createTextElement(
        'span',
        'page-item-meta',
        `${getFormatLabel(page.blob)} · ${formatFileSize(page.blob.size)} · ${page.width}×${page.height} px`,
      )
      info.append(title, meta)

      const badges = document.createElement('div')
      badges.className = 'page-badges'
      if (page.sourceType === 'pdf') {
        badges.append(createBadge('PDF', 'page-badge-pdf'))
      }
      if (isPageRedacted(page)) {
        badges.append(createBadge('Tersensor', 'page-badge-redacted'))
      }
      if (isPageWatermarked(page)) {
        badges.append(createBadge('Watermark', 'page-badge-watermark'))
      }
      if (isPageLocked(page)) {
        badges.append(createBadge('Terkunci', 'page-badge-locked'))
      }

      selectButton.append(
        createThumbnail(page, pageNumber),
        info,
        badges,
      )
      selectButton.addEventListener('click', () => {
        if (selectButton.disabled) return
        options.onSelectPage(page.id)
      })

      const controls = document.createElement('div')
      controls.className = 'page-item-controls'

      const upButton = createActionButton(
        'Naik',
        'button secondary page-control-button',
      )
      upButton.setAttribute('aria-label', `Naikkan halaman ${pageNumber}`)
      const downButton = createActionButton(
        'Turun',
        'button secondary page-control-button',
      )
      downButton.setAttribute('aria-label', `Turunkan halaman ${pageNumber}`)
      const deleteButton = createActionButton(
        'Hapus',
        'button danger page-control-button',
      )
      deleteButton.setAttribute('aria-label', `Hapus halaman ${pageNumber}`)

      upButton.addEventListener('click', () => {
        if (upButton.disabled) return
        options.onMovePage(page.id, 'up')
      })
      downButton.addEventListener('click', () => {
        if (downButton.disabled) return
        options.onMovePage(page.id, 'down')
      })
      deleteButton.addEventListener('click', () => {
        if (deleteButton.disabled) return
        options.onDeletePage(page.id)
      })

      controls.append(upButton, downButton, deleteButton)

      listControls.push(
        { button: selectButton, baseDisabled: false },
        { button: upButton, baseDisabled: index === 0 },
        {
          button: downButton,
          baseDisabled: index === pages.length - 1,
        },
        { button: deleteButton, baseDisabled: false },
      )

      item.append(selectButton, controls)
      list.append(item)
    })

    applyDisabledState()
  }

  function update(
    pages: readonly ScannedPage[],
    selectedPageId: string | null,
  ): void {
    pageCount = pages.length
    count.textContent = `${pageCount}/${MAX_SESSION_PAGES}`
    root.hidden = pageCount === 0
    if (pageCount === 0) {
      hideAddPanel()
    }
    renderList(pages, selectedPageId)
  }

  function setDisabled(next: boolean): void {
    idleDisabled = next
    applyDisabledState()
  }

  function setExporting(next: boolean): void {
    exporting = next
    exportButton.textContent = next ? 'Menyiapkan PDF...' : 'Ekspor PDF'
    exportButton.setAttribute('aria-busy', String(next))
    applyDisabledState()
  }

  applyDisabledState()

  return {
    root,
    update,
    setDisabled,
    setExporting,
    destroy: () => {
      listeners.abort()
      revokeThumbnails()
      listControls = []
      root.remove()
    },
  }
}
