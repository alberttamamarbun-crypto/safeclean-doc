import './style.css'
import {
  validateImageBlob,
  type AllowedImageMime,
  type ImageFormat,
  type ImageValidationResult,
  type ValidatedImageInfo,
} from './core/imageValidation.ts'
import { applyDocumentFilter } from './core/documentFilter.ts'
import { applyRedactionsToBlob } from './core/documentRedaction.ts'
import { applyWatermarkToBlob } from './core/documentWatermark.ts'
import {
  detectDocumentQuad,
  extractDocumentImage,
} from './core/documentScan.ts'
import type { RedactionRegion } from './core/redaction.ts'
import type { WatermarkConfig } from './core/watermark.ts'
import {
  DOCUMENT_FILTERS,
  DOCUMENT_FILTER_LABELS,
  type DocumentFilter,
} from './core/imageFilters.ts'
import {
  inspectImageMetadata,
  stripImageMetadata,
} from './core/imageMetadata.ts'
import {
  buildMetadataComparison,
  type MetadataEntry,
} from './core/metadataSummary.ts'
import {
  MAX_SESSION_PAGES,
  MAX_SESSION_TOTAL_BYTES,
  canAddPageToSession,
  clearPageOcrText,
  clearSessionOcrText,
  createDocumentSession,
  getSessionTotalBytes,
  isPageLocked,
  movePageInSession,
  removePageFromSession,
  type PageMoveDirection,
  type PageSourceType,
  type ScannedPage,
} from './core/session.ts'
import {
  OCR_ERROR_MESSAGE,
  createOcrQueue,
  type OcrLanguage,
  type OcrProgress,
} from './core/ocr.ts'
import {
  PdfImportError,
  importPdfToPages,
} from './core/pdfImport.ts'
import {
  PdfExportError,
  exportSessionToPdf,
  sanitizeExportFilename,
} from './core/pdfExport.ts'
import {
  JpgExportError,
  exportPageToJpg,
} from './core/jpgExport.ts'
import {
  EXPORT_PRESET_LABELS,
  formatDecimalBytes,
} from './core/compression.ts'
import {
  createExportPanelController,
  type ExportRequest,
} from './ui/exportPanel.ts'
import {
  createPageListController,
  type PageListController,
} from './ui/pageList.ts'
import { createCameraController } from './ui/camera.ts'
import {
  createCornerEditorController,
  type CornerEditorApplyPayload,
  type CornerEditorController,
} from './ui/cornerEditor.ts'
import { createFileInputButton } from './ui/fileUpload.ts'
import { createFilterPanelController } from './ui/filterPanel.ts'
import { createMetadataPanelController } from './ui/metadataPanel.ts'
import {
  createOcrPanelController,
  type OcrPanelController,
} from './ui/ocrPanel.ts'
import {
  createPreviewController,
  createPreviewMeta,
} from './ui/preview.ts'
import {
  createRedactionEditorController,
  type RedactionEditorController,
} from './ui/redactionEditor.ts'
import {
  createWatermarkPanelController,
  type WatermarkPanelController,
} from './ui/watermarkPanel.ts'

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

const editFilterButton = createElement('button', 'button secondary', 'Ubah Filter')
editFilterButton.type = 'button'
editFilterButton.hidden = true

const deleteButton = createElement('button', 'button secondary', 'Hapus')
deleteButton.type = 'button'

const resetButton = createElement('button', 'button danger', 'Reset Sesi')
resetButton.type = 'button'

previewActions.append(editFilterButton, deleteButton, resetButton)

const preview = createPreviewController({
  onInvalid: (message) => {
    previewActions.hidden = true
    editFilterButton.hidden = true
    setStatus(message, 'error')
  },
})

interface SourcePage {
  blob: Blob
  name: string
  info: ValidatedImageInfo
  sourceType: PageSourceType
}

interface FilterSource {
  blob: Blob
  name: string
  info: ValidatedImageInfo
  originalName: string
  sourceType: PageSourceType
}

interface FilteredCandidate {
  blob: Blob
  info: ValidatedImageInfo
  filter: DocumentFilter
}

let validationToken = 0
let filterToken = 0
let metadataReportToken = 0
let redactionToken = 0
let watermarkToken = 0
let editor: CornerEditorController | null = null
let redactionEditor: RedactionEditorController | null = null
let watermarkPanel: WatermarkPanelController | null = null
let sourcePage: SourcePage | null = null
let filterSource: FilterSource | null = null
let filteredCandidate: FilteredCandidate | null = null
let activeSavedPageId: string | null = null
let selectedPageId: string | null = null
let filterBusy = false
let metadataBusy = false
let redactionBusy = false
let watermarkBusy = false
let pdfImporting = false
let exportingPdf = false
let pdfImportAbort: AbortController | null = null
let exportAbort: AbortController | null = null
let exportToken = 0
let ocrRunUiToken = 0
let sourceBeforeMetadata: MetadataEntry[] = []
let session = createDocumentSession(createId('session'))
let pageList: PageListController

const downloadUrls = new Set<string>()
const downloadRevokeTimers = new Map<string, number>()

const filterPanel = createFilterPanelController({
  initialFilter: 'original',
  onSelect: (filter) => {
    handleFilterSelect(filter)
  },
  onSave: () => {
    void openRedactionEditor()
  },
})

const metadataPanel = createMetadataPanelController({
  onStrip: () => {
    void handleStripMetadata()
  },
})

pageList = createPageListController({
  onAddPhoto: () => {
    void startCameraFlow()
  },
  onAddImageFile: (file) => {
    void handleFile(file)
  },
  onImportPdfFile: (file) => {
    void handlePdfFile(file)
  },
  onBeforeFilePicker: stopCameraForFilePicker,
  onSelectPage: (pageId) => {
    selectPage(pageId)
  },
  onMovePage: (pageId, direction) => {
    handleMovePage(pageId, direction)
  },
  onDeletePage: (pageId) => {
    handleDeletePage(pageId)
  },
  onExportPdf: () => {
    openExportPanel()
  },
})

const exportPanel = createExportPanelController({
  onExport: (request) => {
    void handleExportRequest(request)
  },
  onCancel: () => {
    handleExportCancel()
  },
  onPresetChange: (preset) => {
    session.exportPreset = preset
  },
})

let ocrPanel: OcrPanelController
const ocrQueue = createOcrQueue({
  getSession: () => session,
  onProgress: (progress: OcrProgress) => {
    ocrPanel.setProgress(progress)
  },
})
ocrPanel = createOcrPanelController({
  onRun: (language) => {
    void handleRunOcr(language)
  },
  onCancel: () => {
    ocrQueue.cancel()
  },
})

const footer = createElement(
  'footer',
  'app-footer',
  'Zero-Upload: file tidak pernah dikirim ke server dan tidak disimpan permanen.',
)

main.append(
  actionsSection,
  status,
  pageList.root,
  exportPanel.root,
  editorHost,
  preview.root,
  filterPanel.root,
  metadataPanel.root,
  ocrPanel.root,
  previewActions,
  footer,
)
app.append(header, main)
syncPageList()

function setStatus(message: string, kind: 'info' | 'error' | 'success'): void {
  status.textContent = message
  status.dataset.kind = kind
  if (pageList) updatePageListControls()
}

function isDocumentFilter(value: string | undefined): value is DocumentFilter {
  return (
    value !== undefined &&
    (DOCUMENT_FILTERS as readonly string[]).includes(value)
  )
}

function getInitialFilter(): DocumentFilter {
  return isDocumentFilter(session.lastFilter)
    ? session.lastFilter
    : 'original'
}

function getPageById(pageId: string | null): ScannedPage | null {
  if (!pageId) return null
  return session.pages.find((page) => page.id === pageId) ?? null
}

function getSelectedPage(): ScannedPage | null {
  return getPageById(selectedPageId)
}

function getActivePage(): ScannedPage | null {
  return getPageById(activeSavedPageId) ?? getPageById(selectedPageId)
}

function isActivePageLocked(): boolean {
  const page = getActivePage()
  return page ? isPageLocked(page) : false
}

function isPageListBusy(): boolean {
  return (
    filterBusy ||
    metadataBusy ||
    redactionBusy ||
    watermarkBusy ||
    pdfImporting ||
    exportingPdf ||
    editor !== null ||
    redactionEditor !== null ||
    watermarkPanel !== null ||
    sourcePage !== null ||
    !filterPanel.root.hidden
  )
}

function updatePageListControls(): void {
  pageList.setDisabled(isPageListBusy())
  pageList.setExporting(exportingPdf)
  ocrPanel.setAvailable(!isPageListBusy() && !ocrQueue.isRunning())
}

function updateExportPanelContext(): void {
  const selected = getSelectedPage()
  const selectedIndex = selected
    ? session.pages.findIndex((page) => page.id === selected.id)
    : -1
  exportPanel.setContext({
    pageCount: session.pages.length,
    selectedPageLabel:
      selectedIndex >= 0 ? `Halaman ${selectedIndex + 1}` : null,
    preset: session.exportPreset,
  })
}

function getOcrTargetLabel(page: ScannedPage): string {
  const index = session.pages.findIndex((item) => item.id === page.id)
  const pageNumber = index >= 0 ? index + 1 : 0
  const name = page.originalMeta.name?.trim()
  return name
    ? `Halaman ${pageNumber || '?'} · ${name}`
    : `Halaman ${pageNumber || '?'}`
}

function updateOcrPanelContext(): void {
  const page = getSelectedPage()
  ocrPanel.setContext({
    pageLabel: page ? getOcrTargetLabel(page) : null,
    ocrCharacterCount:
      page && typeof page.ocrText === 'string' ? page.ocrText.length : null,
  })
  ocrPanel.setAvailable(!isPageListBusy() && !ocrQueue.isRunning())
}

function syncPageList(): void {
  pageList.update(session.pages, selectedPageId)
  updatePageListControls()
  updateExportPanelContext()
  updateOcrPanelContext()
}

async function handleRunOcr(language: OcrLanguage): Promise<void> {
  if (ocrQueue.isRunning()) return
  if (isPageListBusy()) {
    setStatus('Selesaikan proses lain sebelum menjalankan OCR.', 'info')
    return
  }
  const page = getSelectedPage()
  if (!page) return

  const runToken = ++ocrRunUiToken
  ocrPanel.startRunning(getOcrTargetLabel(page))
  ocrPanel.setAvailable(false)

  const result = await ocrQueue.run(page, language)

  if (runToken !== ocrRunUiToken) {
    ocrPanel.setAvailable(!isPageListBusy() && !ocrQueue.isRunning())
    return
  }

  if (result.status === 'success') {
    ocrPanel.finishRun(
      `OCR selesai. Teks OCR tersimpan: ${result.characters} karakter.`,
      'success',
    )
    updateOcrPanelContext()
    setStatus(
      `OCR selesai. Teks OCR tersimpan di memori (${result.characters} karakter).`,
      'success',
    )
    return
  }

  if (result.status === 'cancelled') {
    ocrPanel.finishRun(
      'OCR dibatalkan. Tidak ada teks yang disimpan.',
      'info',
    )
    ocrPanel.setAvailable(!isPageListBusy() && !ocrQueue.isRunning())
    return
  }

  if (result.status === 'stale') {
    ocrPanel.finishRun(
      'Hasil OCR basi diabaikan karena halaman berubah.',
      'info',
    )
    ocrPanel.setAvailable(!isPageListBusy() && !ocrQueue.isRunning())
    return
  }

  if (result.status === 'busy') {
    ocrPanel.finishRun(
      'OCR sedang berjalan. Tunggu atau batalkan proses sebelumnya.',
      'info',
    )
    ocrPanel.setAvailable(!isPageListBusy() && !ocrQueue.isRunning())
    return
  }

  ocrPanel.finishRun(OCR_ERROR_MESSAGE, 'error')
  ocrPanel.setAvailable(!isPageListBusy() && !ocrQueue.isRunning())
  setStatus(OCR_ERROR_MESSAGE, 'error')
}

function openExportPanel(): void {
  if (exportingPdf || session.pages.length === 0 || isPageListBusy()) return
  exportPanel.clearPasswords()
  exportPanel.setMessage('', 'info')
  updateExportPanelContext()
  exportPanel.show()
  setStatus(
    'Atur format, target ukuran, dan enkripsi lalu pilih ekspor.',
    'info',
  )
}

function closeExportPanel(): void {
  exportPanel.clearPasswords()
  exportPanel.setBusy(false)
  exportPanel.hide()
}

function handleExportCancel(): void {
  if (exportingPdf) {
    exportToken += 1
    exportAbort?.abort()
    exportAbort = null
    exportingPdf = false
    exportPanel.setBusy(false)
    exportPanel.clearPasswords()
    exportPanel.hide()
    updatePageListControls()
    setStatus(
      'Ekspor dibatalkan. Tidak ada file yang diunduh.',
      'info',
    )
    return
  }
  closeExportPanel()
}

function releaseFilterSource(): void {
  filterToken += 1
  metadataReportToken += 1
  filterBusy = false
  metadataBusy = false
  filterSource = null
  filteredCandidate = null
  sourcePage = null
  sourceBeforeMetadata = []
}

function getPagePreviewInfo(page: ScannedPage): ValidatedImageInfo {
  const declared = page.blob.type.split(';')[0]?.trim().toLowerCase() ?? ''
  let mime: AllowedImageMime = 'image/png'
  let format: ImageFormat = 'png'
  if (declared === 'image/jpeg') {
    mime = 'image/jpeg'
    format = 'jpeg'
  } else if (declared === 'image/webp') {
    mime = 'image/webp'
    format = 'webp'
  }
  return {
    mime,
    format,
    width: page.width,
    height: page.height,
    bytes: page.blob.size,
  }
}

function getPageDisplayName(page: ScannedPage): string {
  const index = session.pages.findIndex((item) => item.id === page.id)
  const base = page.originalMeta.name || 'Halaman'
  return `${base} · Halaman ${index >= 0 ? index + 1 : '?'}`
}

function showPagePreview(page: ScannedPage): void {
  preview.setPreview(
    page.blob,
    createPreviewMeta(getPageDisplayName(page), getPagePreviewInfo(page)),
  )
  previewActions.hidden = false
  refreshSelectedPageActions()
}

function refreshSelectedPageActions(): void {
  const page = getSelectedPage()
  if (!page) {
    editFilterButton.hidden = true
    return
  }
  const canEdit =
    filterSource !== null &&
    filteredCandidate !== null &&
    activeSavedPageId === page.id &&
    !isPageLocked(page)
  editFilterButton.hidden = !canEdit
}

function selectPage(pageId: string): void {
  if (isPageListBusy()) return
  const page = getPageById(pageId)
  if (!page) return

  validationToken += 1
  releaseFilterSource()
  selectedPageId = pageId
  activeSavedPageId = pageId
  filterPanel.setProcessing(false)
  filterPanel.hide()
  metadataPanel.setProcessing(false)
  metadataPanel.hide()
  showPagePreview(page)
  syncPageList()
  setStatus(
    isPageLocked(page)
      ? `Halaman ${session.pages.findIndex((item) => item.id === pageId) + 1} dipilih dan terkunci.`
      : `Halaman ${session.pages.findIndex((item) => item.id === pageId) + 1} dipilih.`,
    'info',
  )
}

function handleMovePage(pageId: string, direction: PageMoveDirection): void {
  if (isPageListBusy()) return
  if (!movePageInSession(session, pageId, direction)) return
  exportToken += 1
  syncPageList()
  if (selectedPageId === pageId) {
    const page = getPageById(pageId)
    if (page) showPagePreview(page)
  }
  setStatus('Urutan halaman diperbarui.', 'success')
}

function handleDeletePage(pageId: string): void {
  if (isPageListBusy()) return
  const index = session.pages.findIndex((page) => page.id === pageId)
  if (index < 0) return

  const wasSelected = selectedPageId === pageId || activeSavedPageId === pageId
  validationToken += 1
  exportToken += 1
  ocrQueue.cancelPage(pageId)
  const removedPage = removePageFromSession(session, pageId)
  if (removedPage) clearPageOcrText(removedPage)
  session.watermarkConfig = null

  if (wasSelected) {
    releaseFilterSource()
    filterPanel.setProcessing(false)
    filterPanel.hide()
    metadataPanel.setProcessing(false)
    metadataPanel.hide()
    const nextPage =
      session.pages[index] ?? session.pages[index - 1] ?? null
    if (nextPage) {
      selectedPageId = nextPage.id
      activeSavedPageId = nextPage.id
      showPagePreview(nextPage)
    } else {
      selectedPageId = null
      activeSavedPageId = null
      preview.clear()
      previewActions.hidden = true
      editFilterButton.hidden = true
    }
  }

  syncPageList()
  setStatus(
    session.pages.length > 0
      ? `Halaman dihapus dari memori. ${session.pages.length} halaman tersisa di sesi.`
      : 'Semua halaman telah dihapus dari memori.',
    'info',
  )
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

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function disposeRedactionEditor(): void {
  const current = redactionEditor
  redactionEditor = null
  redactionToken += 1
  current?.destroy()
  editorHost.replaceChildren()
}

function disposeWatermarkPanel(): void {
  const current = watermarkPanel
  watermarkPanel = null
  watermarkToken += 1
  current?.destroy()
  editorHost.replaceChildren()
}

function resetFilterWorkspace(): void {
  filterToken += 1
  metadataReportToken += 1
  redactionToken += 1
  watermarkToken += 1
  filterBusy = false
  metadataBusy = false
  redactionBusy = false
  watermarkBusy = false
  disposeRedactionEditor()
  disposeWatermarkPanel()
  filterSource = null
  filteredCandidate = null
  sourcePage = null
  activeSavedPageId = null
  selectedPageId = null
  filterPanel.setSelected(getInitialFilter())
  filterPanel.setProcessing(false)
  filterPanel.setReady(false)
  filterPanel.hide()
  metadataPanel.setProcessing(false)
  metadataPanel.hide()
  editFilterButton.hidden = true
  syncPageList()
}

function buildOriginalMeta(
  entries: MetadataEntry[],
  name: string,
): Record<string, string> {
  const meta = Object.create(null) as Record<string, string>
  meta.name = name
  for (const entry of entries) {
    meta[entry.id] = entry.value
  }
  return meta
}

async function refreshMetadataReport(
  token: number,
  requestToken: number,
  candidateBlob: Blob,
): Promise<void> {
  const reportToken = ++metadataReportToken
  try {
    const afterEntries = await inspectImageMetadata(candidateBlob)
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      reportToken !== metadataReportToken
    ) {
      return
    }
    const comparison = buildMetadataComparison(
      'image',
      sourceBeforeMetadata,
      afterEntries,
    )
    metadataPanel.showComparison(comparison)
  } catch {
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      reportToken !== metadataReportToken
    ) {
      return
    }
    metadataPanel.showError('Metadata hasil tidak dapat diperiksa.')
  }
}

async function handleStripMetadata(): Promise<void> {
  const source = filterSource
  const candidate = filteredCandidate
  if (
    !source ||
    !candidate ||
    filterBusy ||
    metadataBusy ||
    redactionBusy ||
    watermarkBusy ||
    pdfImporting ||
    exportingPdf ||
    redactionEditor ||
    watermarkPanel ||
    isActivePageLocked()
  ) {
    return
  }

  const token = validationToken
  const requestToken = filterToken
  metadataBusy = true
  filterBusy = true
  metadataPanel.setProcessing(true)
  filterPanel.setProcessing(true)
  filterPanel.setReady(false)
  setStatus('Menghapus metadata gambar...', 'info')

  try {
    const stripped = await stripImageMetadata(candidate.blob)
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      filterSource !== source
    ) {
      return
    }

    filteredCandidate = {
      blob: stripped.blob,
      info: stripped.info,
      filter: candidate.filter,
    }
    const label = DOCUMENT_FILTER_LABELS[candidate.filter]
    preview.setPreview(
      stripped.blob,
      createPreviewMeta(`${source.name} · ${label}`, stripped.info),
    )

    const afterEntries = await inspectImageMetadata(stripped.blob)
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      filterSource !== source
    ) {
      return
    }

    const comparison = buildMetadataComparison(
      'image',
      sourceBeforeMetadata,
      afterEntries,
    )
    metadataPanel.showComparison(comparison)
    setStatus(
      comparison.verified
        ? `Metadata gambar dihapus. ${comparison.summary}`
        : `Metadata gambar diproses, tetapi masih ada yang tersisa. ${comparison.summary}`,
      comparison.verified ? 'success' : 'error',
    )
  } catch (error) {
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      filterSource !== source
    ) {
      return
    }
    const message = getErrorMessage(error, 'Metadata gambar gagal dihapus.')
    metadataPanel.showError(message)
    setStatus(message, 'error')
  } finally {
    metadataBusy = false
    if (
      token === validationToken &&
      requestToken === filterToken &&
      filterSource === source
    ) {
      filterBusy = false
      filterPanel.setProcessing(false)
      filterPanel.setReady(true)
      metadataPanel.setProcessing(false)
    }
  }
}

function showPreview(blob: Blob, name: string, info: ValidatedImageInfo): void {
  preview.setPreview(blob, createPreviewMeta(name, info))
  previewActions.hidden = false
  editFilterButton.hidden = true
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

function openFilterPanel(token: number, source: FilterSource): void {
  if (token !== validationToken) return
  const initialFilter = getInitialFilter()
  resetFilterWorkspace()
  filterSource = source
  preview.clear()
  previewActions.hidden = true
  filterPanel.setSelected(initialFilter)
  filterPanel.show()
  updatePageListControls()
  void runFilter(source, initialFilter)
}

function handleFilterSelect(filter: DocumentFilter): void {
  const source = filterSource
  if (
    !source ||
    isActivePageLocked() ||
    redactionBusy ||
    watermarkBusy ||
    pdfImporting ||
    exportingPdf ||
    redactionEditor ||
    watermarkPanel
  ) {
    return
  }
  filterPanel.setSelected(filter)
  void runFilter(source, filter)
}

async function runFilter(
  source: FilterSource,
  filter: DocumentFilter,
): Promise<void> {
  const token = validationToken
  const requestToken = ++filterToken
  filterBusy = true
  filterPanel.setSelected(filter)
  filterPanel.setProcessing(true)
  filterPanel.setReady(false)
  setStatus(`Menerapkan filter ${DOCUMENT_FILTER_LABELS[filter]}...`, 'info')

  try {
    const result = await applyDocumentFilter(source.blob, filter)

    if (requestToken !== filterToken || filterSource !== source) return
    if (token !== validationToken) {
      filterBusy = false
      filterPanel.setProcessing(false)
      filterPanel.setSelected(filteredCandidate?.filter ?? getInitialFilter())
      filterPanel.setReady(filteredCandidate !== null)
      return
    }

    filteredCandidate = {
      blob: result.blob,
      info: result.info,
      filter: result.filter,
    }
    session.lastFilter = result.filter
    filterBusy = false
    const label = DOCUMENT_FILTER_LABELS[result.filter]
    preview.setPreview(
      result.blob,
      createPreviewMeta(`${source.name} · ${label}`, result.info),
    )
    filterPanel.setProcessing(false)
    filterPanel.setReady(true)
    filterPanel.setSelected(result.filter)
    setStatus(
      `Filter ${label} siap (${result.info.width}×${result.info.height} px, ${formatFileSize(result.info.bytes)}). Tekan "Simpan Halaman".`,
      'success',
    )
    void refreshMetadataReport(token, requestToken, result.blob)
  } catch (error) {
    if (requestToken !== filterToken || filterSource !== source) return
    if (token !== validationToken) {
      filterBusy = false
      filterPanel.setProcessing(false)
      filterPanel.setSelected(filteredCandidate?.filter ?? getInitialFilter())
      filterPanel.setReady(filteredCandidate !== null)
      return
    }

    filterBusy = false
    metadataReportToken += 1
    filterPanel.setProcessing(false)
    filterPanel.setSelected(filteredCandidate?.filter ?? getInitialFilter())
    filterPanel.setReady(filteredCandidate !== null)
    metadataPanel.hide()
    setStatus(
      getErrorMessage(error, 'Filter gagal diterapkan. Coba lagi.'),
      'error',
    )
  }
}

function handleSavePage(): boolean {
  const source = filterSource
  const candidate = filteredCandidate
  if (
    !source ||
    !candidate ||
    filterBusy ||
    redactionBusy ||
    watermarkBusy ||
    pdfImporting ||
    exportingPdf ||
    redactionEditor ||
    watermarkPanel ||
    isActivePageLocked()
  ) {
    return false
  }

  const existingId = activeSavedPageId
  const existingIndex = existingId
    ? session.pages.findIndex((page) => page.id === existingId)
    : -1
  if (
    existingIndex < 0 &&
    !canAddPageToSession(session, candidate.blob.size)
  ) {
    const atPageLimit = session.pages.length >= MAX_SESSION_PAGES
    setStatus(
      atPageLimit
        ? `Batas ${MAX_SESSION_PAGES} halaman per sesi tercapai. Hapus halaman lain sebelum menambah.`
        : `Total ukuran sesi melebihi batas ${Math.round(MAX_SESSION_TOTAL_BYTES / 1024 / 1024)} MB. Hapus halaman lain atau gunakan gambar lebih kecil.`,
      'error',
    )
    return false
  }

  const pageId =
    existingIndex >= 0 && existingId ? existingId : createId('page')
  const page: ScannedPage = {
    id: pageId,
    sourceType: source.sourceType,
    originalMeta: buildOriginalMeta(
      sourceBeforeMetadata,
      source.originalName,
    ),
    blob: candidate.blob,
    width: candidate.info.width,
    height: candidate.info.height,
    rotation: 0,
    filter: candidate.filter,
    redactions: [],
    watermarkApplied: false,
  }

  if (existingIndex >= 0) {
    const existingPage = session.pages[existingIndex]
    if (existingPage) {
      ocrQueue.cancelPage(existingPage.id)
      clearPageOcrText(existingPage)
    }
    session.pages[existingIndex] = page
  } else {
    session.pages.push(page)
  }

  activeSavedPageId = pageId
  selectedPageId = pageId
  filterPanel.hide()
  previewActions.hidden = false
  refreshSelectedPageActions()
  syncPageList()

  const label = DOCUMENT_FILTER_LABELS[candidate.filter]
  setStatus(
    `Halaman disimpan di memori (${session.pages.length} halaman). Filter ${label} · ${candidate.info.width}×${candidate.info.height} px · ${formatFileSize(candidate.info.bytes)}.`,
    'success',
  )
  return true
}

async function openRedactionEditor(): Promise<void> {
  const source = filterSource
  const candidate = filteredCandidate
  if (
    !source ||
    !candidate ||
    filterBusy ||
    metadataBusy ||
    redactionBusy ||
    watermarkBusy ||
    pdfImporting ||
    exportingPdf ||
    redactionEditor ||
    watermarkPanel ||
    isActivePageLocked()
  ) {
    return
  }

  const token = validationToken
  const requestToken = filterToken
  const editorToken = ++redactionToken
  disposeEditor()
  redactionBusy = true
  filterPanel.setProcessing(false)
  filterPanel.hide()
  previewActions.hidden = true
  setStatus('Menyiapkan editor sensor...', 'info')
  updatePageListControls()

  let controller: RedactionEditorController
  try {
    controller = await createRedactionEditorController({
      blob: candidate.blob,
      onApply: (regions) =>
        handleApplyRedaction(
          token,
          requestToken,
          editorToken,
          source,
          candidate,
          regions,
        ),
      onSkip: () => {
        handleSkipRedaction(
          token,
          requestToken,
          editorToken,
          source,
          candidate,
        )
      },
      onCancel: () => {
        handleCancelRedaction(
          token,
          requestToken,
          editorToken,
          source,
          candidate,
        )
      },
    })
  } catch (error) {
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      editorToken !== redactionToken
    ) {
      if (
        editorToken === redactionToken &&
        filterSource === source &&
        filteredCandidate === candidate &&
        redactionEditor === null
      ) {
        redactionBusy = false
        filterPanel.setProcessing(false)
        filterPanel.setReady(true)
        filterPanel.show()
        updatePageListControls()
      }
      return
    }
    redactionBusy = false
    filterPanel.setProcessing(false)
    filterPanel.setReady(true)
    filterPanel.show()
    updatePageListControls()
    setStatus(
      getErrorMessage(error, 'Editor sensor gagal dibuka. Coba lagi.'),
      'error',
    )
    return
  }

  if (
    token !== validationToken ||
    requestToken !== filterToken ||
    editorToken !== redactionToken ||
    filterSource !== source ||
    filteredCandidate !== candidate
  ) {
    controller.destroy()
    if (
      editorToken === redactionToken &&
      filterSource === source &&
      filteredCandidate === candidate &&
      redactionEditor === null
    ) {
      redactionBusy = false
      filterPanel.setProcessing(false)
      filterPanel.setReady(true)
      filterPanel.show()
      updatePageListControls()
    }
    return
  }

  redactionEditor = controller
  redactionBusy = false
  editorHost.append(controller.root)
  filterPanel.setProcessing(false)
  filterPanel.setReady(true)
  filterPanel.hide()
  preview.clear()
  previewActions.hidden = true
  editFilterButton.hidden = true
  metadataPanel.setProcessing(false)
  metadataPanel.hide()
  setStatus(
    'Tandai area sensitif pada gambar, lalu terapkan sensor permanen.',
    'info',
  )
}

function handleCancelRedaction(
  token: number,
  requestToken: number,
  editorToken: number,
  source: FilterSource,
  candidate: FilteredCandidate,
): void {
  if (
    token !== validationToken ||
    requestToken !== filterToken ||
    editorToken !== redactionToken ||
    redactionBusy ||
    redactionEditor === null ||
    filterSource !== source ||
    filteredCandidate !== candidate
  ) {
    return
  }

  disposeRedactionEditor()
  filterPanel.setProcessing(false)
  filterPanel.setReady(true)
  filterPanel.show()
  updatePageListControls()
  preview.setPreview(
    candidate.blob,
    createPreviewMeta(
      `${source.name} · ${DOCUMENT_FILTER_LABELS[candidate.filter]}`,
      candidate.info,
    ),
  )
  previewActions.hidden = true
  editFilterButton.hidden = true
  setStatus(
    'Sensor dibatalkan. Area sensitif tidak diubah.',
    'info',
  )
  void refreshMetadataReport(token, requestToken, candidate.blob)
}

function handleSkipRedaction(
  token: number,
  requestToken: number,
  editorToken: number,
  source: FilterSource,
  candidate: FilteredCandidate,
): void {
  if (
    token !== validationToken ||
    requestToken !== filterToken ||
    editorToken !== redactionToken ||
    redactionBusy ||
    redactionEditor === null ||
    filterSource !== source ||
    filteredCandidate !== candidate
  ) {
    return
  }

  disposeRedactionEditor()
  filterPanel.setProcessing(false)
  filterPanel.setReady(true)
  preview.setPreview(
    candidate.blob,
    createPreviewMeta(
      `${source.name} · ${DOCUMENT_FILTER_LABELS[candidate.filter]}`,
      candidate.info,
    ),
  )
  if (!handleSavePage()) return
  setStatus(
    'Sensor dilewati. Halaman disimpan tanpa redaksi.',
    'success',
  )
  void refreshMetadataReport(token, requestToken, candidate.blob)
  const savedPageId = activeSavedPageId
  if (savedPageId && filteredCandidate === candidate) {
    void openWatermarkPanel({
      pageId: savedPageId,
      sourceWasRedacted: false,
      displayName: `${source.name} · ${DOCUMENT_FILTER_LABELS[candidate.filter]}`,
    })
  }
}

async function handleApplyRedaction(
  token: number,
  requestToken: number,
  editorToken: number,
  source: FilterSource,
  candidate: FilteredCandidate,
  regions: RedactionRegion[],
): Promise<void> {
  if (
    token !== validationToken ||
    requestToken !== filterToken ||
    editorToken !== redactionToken ||
    redactionBusy ||
    redactionEditor === null ||
    filterSource !== source ||
    filteredCandidate !== candidate
  ) {
    return
  }

  redactionBusy = true
  filterBusy = true
  setStatus('Menerapkan sensor permanen...', 'info')

  try {
    const redacted = await applyRedactionsToBlob(candidate.blob, regions)
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      editorToken !== redactionToken ||
      filterSource !== source ||
      filteredCandidate !== candidate
    ) {
      return
    }

    const afterEntries = await inspectImageMetadata(redacted.blob)
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      editorToken !== redactionToken ||
      filterSource !== source ||
      filteredCandidate !== candidate
    ) {
      return
    }

    const comparison = buildMetadataComparison(
      'image',
      sourceBeforeMetadata,
      afterEntries,
    )
    if (!comparison.verified || comparison.remainingSensitive.length > 0) {
      throw new Error(
        'Verifikasi gagal: metadata sensitif masih terdeteksi pada gambar hasil sensor.',
      )
    }

    const existingId = activeSavedPageId
    const existingIndex = existingId
      ? session.pages.findIndex((page) => page.id === existingId)
      : -1
    const existingPage = existingIndex >= 0 ? session.pages[existingIndex] : null
    const sizeDelta = existingPage
      ? redacted.blob.size - existingPage.blob.size
      : redacted.blob.size
    if (
      sizeDelta > 0 &&
      getSessionTotalBytes(session) + sizeDelta > MAX_SESSION_TOTAL_BYTES
    ) {
      throw new Error(
        `Total ukuran sesi melebihi batas ${Math.round(MAX_SESSION_TOTAL_BYTES / 1024 / 1024)} MB. Hapus halaman lain atau gunakan gambar lebih kecil.`,
      )
    }
    if (existingIndex < 0 && !canAddPageToSession(session, redacted.blob.size)) {
      throw new Error(
        session.pages.length >= MAX_SESSION_PAGES
          ? `Batas ${MAX_SESSION_PAGES} halaman per sesi tercapai.`
          : `Total ukuran sesi melebihi batas ${Math.round(MAX_SESSION_TOTAL_BYTES / 1024 / 1024)} MB.`,
      )
    }
    const pageId =
      existingIndex >= 0 && existingId ? existingId : createId('page')
    const label = DOCUMENT_FILTER_LABELS[candidate.filter]
    const committedCandidate: FilteredCandidate = {
      blob: redacted.blob,
      info: redacted.info,
      filter: candidate.filter,
    }
    const page: ScannedPage = {
      id: pageId,
      sourceType: source.sourceType,
      originalMeta: buildOriginalMeta(
        sourceBeforeMetadata,
        source.originalName,
      ),
      blob: redacted.blob,
      width: redacted.info.width,
      height: redacted.info.height,
      rotation: 0,
      filter: candidate.filter,
      redactions: redacted.regions.map((region) => ({
        x: region.x,
        y: region.y,
        w: region.width,
        h: region.height,
      })),
      watermarkApplied: false,
    }

    disposeRedactionEditor()
    filterBusy = false
    redactionBusy = false
    sourcePage = null
    filterSource = null
    filteredCandidate = committedCandidate
    sourceBeforeMetadata = []
    if (existingIndex >= 0) {
      if (existingPage) {
        ocrQueue.cancelPage(existingPage.id)
        clearPageOcrText(existingPage)
      }
      session.pages[existingIndex] = page
    } else {
      session.pages.push(page)
    }
    activeSavedPageId = pageId
    selectedPageId = pageId
    filterPanel.setProcessing(false)
    filterPanel.hide()
    editFilterButton.hidden = true
    preview.setPreview(
      redacted.blob,
      createPreviewMeta(`${source.name} · ${label}`, redacted.info),
    )
    previewActions.hidden = false
    metadataPanel.setProcessing(false)
    metadataPanel.showComparison(comparison)
    syncPageList()
    setStatus(
      `Sensor permanen diterapkan. Halaman disimpan di memori (${session.pages.length} halaman). Filter ${label} · ${redacted.info.width}×${redacted.info.height} px · ${formatFileSize(redacted.info.bytes)}.`,
      'success',
    )
    void openWatermarkPanel({
      pageId,
      sourceWasRedacted: true,
      displayName: `${source.name} · ${label}`,
    })
  } catch (error) {
    if (
      token !== validationToken ||
      requestToken !== filterToken ||
      editorToken !== redactionToken ||
      filterSource !== source ||
      filteredCandidate !== candidate
    ) {
      return
    }
    filterBusy = false
    redactionBusy = false
    setStatus(
      getErrorMessage(
        error,
        'Sensor permanen gagal diterapkan. Coba lagi.',
      ),
      'error',
    )
  }
}

interface WatermarkPanelTarget {
  pageId: string
  sourceWasRedacted: boolean
  displayName: string
}

function restoreWatermarkPagePreview(
  pageId: string,
  candidate: FilteredCandidate,
  displayName: string,
): void {
  const page = session.pages.find((item) => item.id === pageId)
  if (!page) return
  preview.setPreview(
    candidate.blob,
    createPreviewMeta(displayName, candidate.info),
  )
  previewActions.hidden = false
  refreshSelectedPageActions()
  filterPanel.setProcessing(false)
  metadataPanel.setProcessing(false)
  syncPageList()
}

async function openWatermarkPanel(
  target: WatermarkPanelTarget,
): Promise<void> {
  const token = validationToken
  const candidate = filteredCandidate
  const page = session.pages.find((item) => item.id === target.pageId)
  if (
    !candidate ||
    !page ||
    page.blob !== candidate.blob ||
    filterBusy ||
    redactionBusy ||
    watermarkBusy ||
    pdfImporting ||
    exportingPdf ||
    redactionEditor ||
    watermarkPanel ||
    page.watermarkApplied === true
  ) {
    return
  }

  const panelToken = ++watermarkToken
  watermarkBusy = true
  filterPanel.setProcessing(false)
  filterPanel.hide()
  preview.clear()
  previewActions.hidden = true
  editFilterButton.hidden = true
  setStatus('Menyiapkan panel watermark...', 'info')
  updatePageListControls()

  let controller: WatermarkPanelController
  try {
    controller = await createWatermarkPanelController({
      blob: candidate.blob,
      info: candidate.info,
      sourceWasRedacted: target.sourceWasRedacted,
      initialConfig: session.watermarkConfig,
      onSaveWithoutWatermark: () => {
        handleDismissWatermark(
          token,
          panelToken,
          target,
          candidate,
          'saved',
        )
      },
      onApply: (config) =>
        handleApplyWatermark(
          token,
          panelToken,
          target,
          candidate,
          config,
        ),
      onCancel: () => {
        handleDismissWatermark(
          token,
          panelToken,
          target,
          candidate,
          'cancelled',
        )
      },
    })
  } catch (error) {
    if (
      token === validationToken &&
      panelToken === watermarkToken &&
      filteredCandidate === candidate
    ) {
      watermarkBusy = false
      restoreWatermarkPagePreview(
        target.pageId,
        candidate,
        target.displayName,
      )
      setStatus(
        getErrorMessage(error, 'Panel watermark gagal dibuka. Coba lagi.'),
        'error',
      )
    }
    return
  }

  if (
    token !== validationToken ||
    panelToken !== watermarkToken ||
    filteredCandidate !== candidate
  ) {
    controller.destroy()
    if (panelToken === watermarkToken) {
      watermarkBusy = false
    }
    return
  }

  watermarkPanel = controller
  watermarkBusy = false
  editorHost.append(controller.root)
  filterPanel.hide()
  preview.clear()
  previewActions.hidden = true
  editFilterButton.hidden = true
  metadataPanel.setProcessing(false)
  setStatus(
    'Pilih "Tanpa Watermark" atau "Pakai Watermark", lalu simpan halaman.',
    'info',
  )
}

function handleDismissWatermark(
  token: number,
  panelToken: number,
  target: WatermarkPanelTarget,
  candidate: FilteredCandidate,
  action: 'saved' | 'cancelled',
): void {
  if (
    token !== validationToken ||
    panelToken !== watermarkToken ||
    watermarkBusy ||
    watermarkPanel === null ||
    filteredCandidate !== candidate
  ) {
    return
  }

  const page = session.pages.find((item) => item.id === target.pageId)
  if (!page || page.blob !== candidate.blob) return

  disposeWatermarkPanel()
  watermarkBusy = false
  restoreWatermarkPagePreview(target.pageId, candidate, target.displayName)
  setStatus(
    action === 'saved'
      ? 'Halaman disimpan tanpa watermark.'
      : 'Watermark dibatalkan. Halaman tidak diubah.',
    action === 'saved' ? 'success' : 'info',
  )
}

async function handleApplyWatermark(
  token: number,
  panelToken: number,
  target: WatermarkPanelTarget,
  candidate: FilteredCandidate,
  config: WatermarkConfig,
): Promise<void> {
  if (
    token !== validationToken ||
    panelToken !== watermarkToken ||
    watermarkBusy ||
    watermarkPanel === null ||
    filteredCandidate !== candidate
  ) {
    return
  }

  const initialPage = session.pages.find(
    (item) => item.id === target.pageId,
  )
  if (!initialPage || initialPage.blob !== candidate.blob) return

  watermarkBusy = true
  watermarkPanel.setProcessing(true)
  setStatus('Menerapkan watermark ke dalam piksel gambar...', 'info')

  try {
    const watermarked = await applyWatermarkToBlob(candidate.blob, config, {
      sourceWasRedacted: target.sourceWasRedacted,
    })

    if (
      token !== validationToken ||
      panelToken !== watermarkToken ||
      filteredCandidate !== candidate
    ) {
      if (panelToken === watermarkToken) {
        watermarkBusy = false
        watermarkPanel?.setProcessing(false)
      }
      return
    }

    const page = session.pages.find((item) => item.id === target.pageId)
    if (
      !page ||
      page.blob !== candidate.blob ||
      watermarkPanel === null
    ) {
      watermarkBusy = false
      watermarkPanel?.setProcessing(false)
      return
    }

    const watermarkDelta = watermarked.blob.size - page.blob.size
    if (
      watermarkDelta > 0 &&
      getSessionTotalBytes(session) + watermarkDelta >
        MAX_SESSION_TOTAL_BYTES
    ) {
      throw new Error(
        `Total ukuran sesi melebihi batas ${Math.round(MAX_SESSION_TOTAL_BYTES / 1024 / 1024)} MB. Gunakan gambar lebih kecil.`,
      )
    }

    ocrQueue.cancelPage(page.id)
    clearPageOcrText(page)
    page.blob = watermarked.blob
    page.width = watermarked.info.width
    page.height = watermarked.info.height
    page.watermarkApplied = true

    filteredCandidate = {
      blob: watermarked.blob,
      info: watermarked.info,
      filter: candidate.filter,
    }
    session.watermarkConfig = { ...config }
    selectedPageId = target.pageId
    activeSavedPageId = target.pageId
    sourcePage = null
    filterSource = null
    sourceBeforeMetadata = []

    watermarkBusy = false
    disposeWatermarkPanel()
    preview.setPreview(
      watermarked.blob,
      createPreviewMeta(target.displayName, watermarked.info),
    )
    previewActions.hidden = false
    editFilterButton.hidden = true
    metadataPanel.setProcessing(false)
    syncPageList()
    setStatus(
      `Watermark diterapkan ke dalam piksel halaman (${watermarked.info.width}×${watermarked.info.height} px · ${formatFileSize(watermarked.info.bytes)}).`,
      'success',
    )
  } catch (error) {
    if (token !== validationToken || panelToken !== watermarkToken) {
      if (panelToken === watermarkToken) {
        watermarkBusy = false
        watermarkPanel?.setProcessing(false)
      }
      return
    }
    watermarkBusy = false
    watermarkPanel?.setProcessing(false)
    const message = getErrorMessage(
      error,
      'Watermark gagal diterapkan. Coba lagi.',
    )
    watermarkPanel?.showError(message)
    setStatus(message, 'error')
  }
}

function handleCancelEditor(token: number): void {
  if (token !== validationToken) return
  validationToken += 1
  disposeEditor()
  const source = sourcePage
  sourcePage = null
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
    openFilterPanel(token, {
      blob: extracted.blob,
      name: createCroppedName(source.name),
      info: extracted.info,
      originalName: source.name,
      sourceType: source.sourceType,
    })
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
  sourceType: PageSourceType,
): Promise<void> {
  const token = validationToken
  disposeEditor()
  resetFilterWorkspace()
  preview.clear()
  previewActions.hidden = true
  fallbackPanel.hidden = true
  sourcePage = { blob, name, info, sourceType }
  setStatus('Mendeteksi tepi dokumen...', 'info')

  let detection: Awaited<ReturnType<typeof detectDocumentQuad>>
  try {
    detection = await detectDocumentQuad(blob)
  } catch (error) {
    if (token !== validationToken) return
    sourcePage = null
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
    sourcePage = null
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
  if (pdfImporting || exportingPdf) return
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

  let beforeEntries: MetadataEntry[] = []
  try {
    beforeEntries = await inspectImageMetadata(file)
  } catch {
    beforeEntries = []
  }

  if (token !== validationToken) return
  sourceBeforeMetadata = beforeEntries
  await openCornerEditor(file, file.name, result.info, 'image')
}

function revokeDownloadUrl(url: string): void {
  const timer = downloadRevokeTimers.get(url)
  if (timer !== undefined) {
    window.clearTimeout(timer)
    downloadRevokeTimers.delete(url)
  }
  if (downloadUrls.delete(url)) {
    URL.revokeObjectURL(url)
  }
}

function revokeAllDownloadUrls(): void {
  for (const url of Array.from(downloadUrls)) {
    revokeDownloadUrl(url)
  }
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  downloadUrls.add(url)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.rel = 'noopener'
    anchor.hidden = true
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  } catch (error) {
    revokeDownloadUrl(url)
    throw error
  }

  const timer = window.setTimeout(() => {
    revokeDownloadUrl(url)
  }, 3000)
  downloadRevokeTimers.set(url, timer)
}

async function handlePdfFile(file: File): Promise<void> {
  if (pdfImporting || isPageListBusy()) return

  const token = ++validationToken
  const importSession = session
  const controller = new AbortController()
  pdfImportAbort?.abort()
  pdfImportAbort = controller
  pdfImporting = true
  updatePageListControls()
  setStatus('Memeriksa dan mengimpor PDF secara lokal...', 'info')

  try {
    const importedPages = await importPdfToPages(file, {
      session: importSession,
      fileName: file.name,
      signal: controller.signal,
      onProgress: (completed, total) => {
        if (
          token !== validationToken ||
          pdfImportAbort !== controller ||
          controller.signal.aborted
        ) {
          return
        }
        setStatus(
          `Merender halaman PDF ${completed}/${total} secara lokal...`,
          'info',
        )
      },
    })

    if (
      token !== validationToken ||
      session !== importSession ||
      pdfImportAbort !== controller ||
      controller.signal.aborted
    ) {
      return
    }

    if (
      session.pages.length + importedPages.length > MAX_SESSION_PAGES
    ) {
      throw new PdfImportError(
        'TOO_MANY_PAGES',
        `Jumlah halaman melebihi batas ${MAX_SESSION_PAGES} halaman per sesi.`,
      )
    }

    let projectedBytes = getSessionTotalBytes(session)
    for (const page of importedPages) {
      projectedBytes += page.blob.size
      if (projectedBytes > MAX_SESSION_TOTAL_BYTES) {
        throw new PdfImportError(
          'SESSION_TOO_LARGE',
          `Total ukuran sesi melebihi batas ${Math.round(MAX_SESSION_TOTAL_BYTES / 1024 / 1024)} MB.`,
        )
      }
    }

    releaseFilterSource()
    disposeRedactionEditor()
    disposeWatermarkPanel()
    filterPanel.setProcessing(false)
    filterPanel.hide()
    metadataPanel.setProcessing(false)
    metadataPanel.hide()
    filterPanel.setSelected(getInitialFilter())

    session.pages.push(...importedPages)
    const firstPage = importedPages[0]
    selectedPageId = firstPage.id
    activeSavedPageId = firstPage.id
    showPagePreview(firstPage)
    syncPageList()
    setStatus(
      `${importedPages.length} halaman PDF diimpor ke memori. Total ${session.pages.length} halaman di sesi.`,
      'success',
    )
  } catch (error) {
    if (
      token !== validationToken ||
      session !== importSession ||
      controller.signal.aborted
    ) {
      return
    }
    if (error instanceof PdfImportError && error.code === 'CANCELLED') {
      return
    }
    setStatus(
      error instanceof PdfImportError
        ? error.message
        : getErrorMessage(error, 'PDF gagal diimpor. Coba lagi dengan file lain.'),
      'error',
    )
  } finally {
    if (pdfImportAbort === controller) {
      pdfImportAbort = null
      pdfImporting = false
    }
    if (token === validationToken) {
      updatePageListControls()
    }
  }
}

async function handleExportRequest(request: ExportRequest): Promise<void> {
  if (exportingPdf || session.pages.length === 0) {
    request.password = undefined
    return
  }

  const exportId = ++exportToken
  const controller = new AbortController()
  const pages = [...session.pages]
  const selectedPage = getSelectedPage()
  exportAbort = controller
  exportingPdf = true
  updatePageListControls()
  exportPanel.setBusy(true)
  exportPanel.setMessage('Menyiapkan hasil ekspor...', 'info')
  setStatus(
    request.format === 'jpg'
      ? 'Menyiapkan JPG halaman terpilih...'
      : `Menyiapkan PDF ${pages.length} halaman (${EXPORT_PRESET_LABELS[request.preset]})...`,
    'info',
  )

  try {
    if (request.format === 'jpg') {
      if (!selectedPage) {
        throw new JpgExportError(
          'INVALID_PAGE',
          'Pilih halaman terlebih dahulu untuk ekspor JPG.',
        )
      }
      const result = await exportPageToJpg(selectedPage, {
        preset: request.preset,
        signal: controller.signal,
      })
      if (exportId !== exportToken || controller.signal.aborted) return

      triggerDownload(result.blob, result.filename)
      const sizeLabel = formatFileSize(result.blob.size)
      if (result.targetMet) {
        const message = `JPG siap diunduh (${sizeLabel}). Metadata telah diverifikasi bersih.`
        exportPanel.setMessage(message, 'success')
        setStatus(message, 'success')
      } else {
        const targetLabel =
          result.targetBytes !== null
            ? formatDecimalBytes(result.targetBytes)
            : 'target'
        const message = `JPG dibuat (${sizeLabel}), tetapi target ${targetLabel} belum tercapai. Metadata telah diverifikasi bersih.`
        exportPanel.setMessage(message, 'warning')
        setStatus(message, 'info')
      }
      return
    }

    const result = await exportSessionToPdf(pages, {
      preset: request.preset,
      password: request.password,
      signal: controller.signal,
      onProgress: (progress) => {
        if (exportId !== exportToken || controller.signal.aborted) return
        const message = `Mengompres halaman ${progress.completed}/${progress.total} (putaran ${progress.round}/${progress.roundCount})...`
        exportPanel.setMessage(message, 'info')
        setStatus(message, 'info')
      },
    })
    if (exportId !== exportToken || controller.signal.aborted) return

    const rawName = pages[0]?.originalMeta.name ?? ''
    const baseName = rawName.replace(/\.(pdf|png|jpe?g|webp)$/i, '')
    const filename = sanitizeExportFilename(baseName, 'pdf')
    triggerDownload(result.blob, filename)
    const sizeLabel = formatFileSize(result.blob.size)
    const safetyNote = result.encrypted
      ? 'PDF terenkripsi AES-256.'
      : 'Metadata telah diverifikasi bersih.'
    if (result.targetMet) {
      const message = `PDF ${pages.length} halaman siap diunduh (${sizeLabel}). ${safetyNote}`
      exportPanel.setMessage(message, 'success')
      setStatus(message, 'success')
    } else {
      const targetLabel =
        result.targetBytes !== null
          ? formatDecimalBytes(result.targetBytes)
          : 'target'
      const message = `PDF dibuat (${sizeLabel}), tetapi target ${targetLabel} belum tercapai. ${safetyNote}`
      exportPanel.setMessage(message, 'warning')
      setStatus(message, 'info')
    }
  } catch (error) {
    if (exportId !== exportToken || controller.signal.aborted) return
    const message =
      error instanceof PdfExportError || error instanceof JpgExportError
        ? error.message
        : getErrorMessage(error, 'Ekspor gagal. Coba lagi.')
    exportPanel.setMessage(message, 'error')
    setStatus(message, 'error')
  } finally {
    request.password = undefined
    if (exportId === exportToken) {
      exportAbort = null
      exportingPdf = false
      exportPanel.setBusy(false)
      exportPanel.clearPasswords()
      updatePageListControls()
    }
  }
}

const camera = createCameraController(video, {
  onError: (_code, message) => {
    setCameraActive(false)
    showFallbackButton()
    setStatus(message, 'error')
  },
  onCapture: async (blob, width, height) => {
    if (pdfImporting || exportingPdf) {
      setCameraActive(false)
      setStatus('Tunggu proses impor atau ekspor selesai.', 'info')
      return
    }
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

    let beforeEntries: MetadataEntry[] = []
    try {
      beforeEntries = await inspectImageMetadata(file)
    } catch {
      beforeEntries = []
    }

    if (token !== validationToken) return
    sourceBeforeMetadata = beforeEntries
    await openCornerEditor(file, name, result.info, 'camera')
  },
  onStop: () => {
    setCameraActive(false)
  },
})

async function startCameraFlow(): Promise<void> {
  if (pdfImporting || exportingPdf) {
    setStatus('Tunggu proses impor atau ekspor selesai.', 'info')
    return
  }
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
}

startButton.addEventListener('click', () => {
  void startCameraFlow()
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

editFilterButton.addEventListener('click', () => {
  const candidate = filteredCandidate
  if (
    !filterSource ||
    !candidate ||
    isActivePageLocked() ||
    redactionBusy ||
    watermarkBusy ||
    pdfImporting ||
    exportingPdf ||
    redactionEditor ||
    watermarkPanel
  ) {
    return
  }
  previewActions.hidden = true
  editFilterButton.hidden = true
  filterPanel.setSelected(candidate.filter)
  filterPanel.setProcessing(false)
  filterPanel.setReady(true)
  filterPanel.show()
  updatePageListControls()
  setStatus(
    'Pilih filter lain lalu simpan halaman untuk memperbarui hasil.',
    'info',
  )
})

deleteButton.addEventListener('click', () => {
  const deletingId = activeSavedPageId ?? selectedPageId
  if (deletingId) {
    handleDeletePage(deletingId)
    return
  }
  validationToken += 1
  disposeEditor()
  sourcePage = null
  sourceBeforeMetadata = []
  resetFilterWorkspace()
  preview.clear()
  previewActions.hidden = true
  setStatus('Pratinjau dihapus dari memori.', 'info')
})

function resetWholeSession(): void {
  validationToken += 1
  exportToken += 1
  ocrRunUiToken += 1
  ocrQueue.cancel()
  clearSessionOcrText(session)
  ocrPanel.reset()
  pdfImportAbort?.abort()
  pdfImportAbort = null
  exportAbort?.abort()
  exportAbort = null
  pdfImporting = false
  exportingPdf = false
  exportPanel.reset()
  disposeEditor()
  disposeRedactionEditor()
  disposeWatermarkPanel()
  sourcePage = null
  sourceBeforeMetadata = []
  resetFilterWorkspace()
  revokeAllDownloadUrls()
  session = createDocumentSession(createId('session'))
  selectedPageId = null
  activeSavedPageId = null
  camera.stop()
  setCameraActive(false)
  preview.clear()
  previewActions.hidden = true
  fallbackPanel.hidden = true
  filterPanel.setSelected('original')
  pageList.update([], null)
  updatePageListControls()
  updateExportPanelContext()
  updateOcrPanelContext()
}

resetButton.addEventListener('click', () => {
  resetWholeSession()
  setStatus('Sesi direset. Semua pratinjau di memori telah dibersihkan.', 'info')
})

window.addEventListener(
  'pagehide',
  () => {
    validationToken += 1
    exportToken += 1
    ocrRunUiToken += 1
    ocrQueue.cancel()
    clearSessionOcrText(session)
    pdfImportAbort?.abort()
    pdfImportAbort = null
    exportAbort?.abort()
    exportAbort = null
    exportPanel.reset()
    disposeEditor()
    disposeRedactionEditor()
    disposeWatermarkPanel()
    sourcePage = null
    sourceBeforeMetadata = []
    revokeAllDownloadUrls()
    session.pages.length = 0
    session.watermarkConfig = null
    pageList.destroy()
    exportPanel.destroy()
    filterPanel.destroy()
    metadataPanel.destroy()
    ocrPanel.destroy()
    camera.dispose()
    preview.dispose()
  },
  { once: true },
)
