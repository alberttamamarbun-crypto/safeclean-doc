import './style.css'
import {
  validateImageBlob,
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
  createDocumentSession,
  type PageSourceType,
  type ScannedPage,
} from './core/session.ts'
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
let filterBusy = false
let metadataBusy = false
let redactionBusy = false
let watermarkBusy = false
let permanentRedactionApplied = false
let watermarkApplied = false
let sourceBeforeMetadata: MetadataEntry[] = []
let session = createDocumentSession(createId('session'))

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

const footer = createElement(
  'footer',
  'app-footer',
  'Zero-Upload: file tidak pernah dikirim ke server dan tidak disimpan permanen.',
)

main.append(
  actionsSection,
  status,
  editorHost,
  preview.root,
  filterPanel.root,
  metadataPanel.root,
  previewActions,
  footer,
)
app.append(header, main)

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
  watermarkApplied = false
  permanentRedactionApplied = false
  disposeRedactionEditor()
  disposeWatermarkPanel()
  filterSource = null
  filteredCandidate = null
  activeSavedPageId = null
  filterPanel.setSelected('original')
  filterPanel.setProcessing(false)
  filterPanel.setReady(false)
  filterPanel.hide()
  metadataPanel.setProcessing(false)
  metadataPanel.hide()
  editFilterButton.hidden = true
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
    redactionEditor ||
    watermarkPanel ||
    permanentRedactionApplied ||
    watermarkApplied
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
  resetFilterWorkspace()
  filterSource = source
  preview.clear()
  previewActions.hidden = true
  filterPanel.setSelected('original')
  filterPanel.show()
  void runFilter(source, 'original')
}

function handleFilterSelect(filter: DocumentFilter): void {
  const source = filterSource
  if (
    !source ||
    permanentRedactionApplied ||
    watermarkApplied ||
    redactionBusy ||
    watermarkBusy ||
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
      filterPanel.setSelected(filteredCandidate?.filter ?? 'original')
      filterPanel.setReady(filteredCandidate !== null)
      return
    }

    filteredCandidate = {
      blob: result.blob,
      info: result.info,
      filter: result.filter,
    }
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
      filterPanel.setSelected(filteredCandidate?.filter ?? 'original')
      filterPanel.setReady(filteredCandidate !== null)
      return
    }

    filterBusy = false
    metadataReportToken += 1
    filterPanel.setProcessing(false)
    filterPanel.setSelected(filteredCandidate?.filter ?? 'original')
    filterPanel.setReady(filteredCandidate !== null)
    metadataPanel.hide()
    setStatus(
      getErrorMessage(error, 'Filter gagal diterapkan. Coba lagi.'),
      'error',
    )
  }
}

function handleSavePage(): void {
  const source = filterSource
  const candidate = filteredCandidate
  if (
    !source ||
    !candidate ||
    filterBusy ||
    redactionBusy ||
    watermarkBusy ||
    redactionEditor ||
    watermarkPanel ||
    permanentRedactionApplied ||
    watermarkApplied
  ) {
    return
  }

  const existingId = activeSavedPageId
  const existingIndex = existingId
    ? session.pages.findIndex((page) => page.id === existingId)
    : -1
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
  }

  if (existingIndex >= 0) {
    session.pages[existingIndex] = page
  } else {
    session.pages.push(page)
  }

  activeSavedPageId = pageId
  filterPanel.hide()
  previewActions.hidden = false
  editFilterButton.hidden = false

  const label = DOCUMENT_FILTER_LABELS[candidate.filter]
  setStatus(
    `Halaman disimpan di memori (${session.pages.length} halaman). Filter ${label} · ${candidate.info.width}×${candidate.info.height} px · ${formatFileSize(candidate.info.bytes)}.`,
    'success',
  )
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
    redactionEditor ||
    watermarkPanel ||
    permanentRedactionApplied ||
    watermarkApplied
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
      }
      return
    }
    redactionBusy = false
    filterPanel.setProcessing(false)
    filterPanel.setReady(true)
    filterPanel.show()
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
  handleSavePage()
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
    }

    disposeRedactionEditor()
    filterBusy = false
    redactionBusy = false
    sourcePage = null
    filterSource = null
    filteredCandidate = committedCandidate
    sourceBeforeMetadata = []
    permanentRedactionApplied = true
    if (existingIndex >= 0) {
      session.pages[existingIndex] = page
    } else {
      session.pages.push(page)
    }
    activeSavedPageId = pageId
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
  editFilterButton.hidden = permanentRedactionApplied || watermarkApplied
  filterPanel.setProcessing(false)
  metadataPanel.setProcessing(false)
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
    redactionEditor ||
    watermarkPanel ||
    watermarkApplied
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

    page.blob = watermarked.blob
    page.width = watermarked.info.width
    page.height = watermarked.info.height
    delete page.ocrText

    filteredCandidate = {
      blob: watermarked.blob,
      info: watermarked.info,
      filter: candidate.filter,
    }
    watermarkApplied = true
    session.watermarkConfig = { ...config }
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

editFilterButton.addEventListener('click', () => {
  const candidate = filteredCandidate
  if (
    !filterSource ||
    !candidate ||
    permanentRedactionApplied ||
    watermarkApplied ||
    redactionBusy ||
    watermarkBusy ||
    redactionEditor ||
    watermarkPanel
  ) {
    return
  }
  previewActions.hidden = true
  filterPanel.setSelected(candidate.filter)
  filterPanel.setProcessing(false)
  filterPanel.setReady(true)
  filterPanel.show()
  setStatus(
    'Pilih filter lain lalu simpan halaman untuk memperbarui hasil.',
    'info',
  )
})

deleteButton.addEventListener('click', () => {
  validationToken += 1
  disposeEditor()
  sourcePage = null
  sourceBeforeMetadata = []
  const deletingId = activeSavedPageId
  if (deletingId) {
    const index = session.pages.findIndex((page) => page.id === deletingId)
    if (index >= 0) session.pages.splice(index, 1)
  }
  session.watermarkConfig = null
  resetFilterWorkspace()
  preview.clear()
  previewActions.hidden = true
  setStatus(
    deletingId
      ? `Halaman dihapus dari memori. ${session.pages.length} halaman tersisa di sesi.`
      : 'Pratinjau dihapus dari memori.',
    'info',
  )
})

resetButton.addEventListener('click', () => {
  validationToken += 1
  disposeEditor()
  sourcePage = null
  sourceBeforeMetadata = []
  resetFilterWorkspace()
  session = createDocumentSession(createId('session'))
  session.watermarkConfig = null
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
    sourceBeforeMetadata = []
    resetFilterWorkspace()
    session.pages.length = 0
    session.watermarkConfig = null
    filterPanel.destroy()
    metadataPanel.destroy()
    camera.dispose()
    preview.dispose()
  },
  { once: true },
)
