import {
  DEFAULT_OCR_LANGUAGE,
  isOcrLanguage,
  type OcrLanguage,
  type OcrProgress,
} from '../core/ocr.ts'

export const OCR_LANGUAGE_LABELS: Record<OcrLanguage, string> = {
  ind: 'Indonesia',
  eng: 'Inggris',
  'ind+eng': 'Indonesia + Inggris',
}

export interface OcrPanelContext {
  pageLabel: string | null
  ocrCharacterCount: number | null
}

export interface OcrPanelOptions {
  onRun: (language: OcrLanguage) => void
  onCancel: () => void
}

export type OcrPanelMessageKind = 'info' | 'success' | 'error'

export interface OcrPanelController {
  root: HTMLElement
  setContext: (context: OcrPanelContext) => void
  setAvailable: (available: boolean) => void
  getLanguage: () => OcrLanguage
  startRunning: (targetLabel: string) => void
  setProgress: (progress: OcrProgress) => void
  finishRun: (message: string, kind: OcrPanelMessageKind) => void
  reset: () => void
  destroy: () => void
}

export function createOcrPanelController(
  options: OcrPanelOptions,
): OcrPanelController {
  const root = document.createElement('section')
  root.className = 'card ocr-panel'
  root.hidden = true
  root.setAttribute('aria-label', 'OCR halaman dokumen')

  const heading = document.createElement('h2')
  heading.className = 'card-title'
  heading.textContent = 'OCR Halaman'

  const note = document.createElement('p')
  note.className = 'ocr-note'
  note.textContent =
    'Kenali teks pada halaman terpilih secara lokal di perangkat. Teks hanya disimpan di memori.'

  const targetLine = document.createElement('p')
  targetLine.className = 'ocr-target'

  const field = document.createElement('div')
  field.className = 'ocr-field'
  const languageLabel = document.createElement('label')
  languageLabel.className = 'ocr-field-label'
  languageLabel.htmlFor = 'ocr-language'
  languageLabel.textContent = 'Bahasa OCR'
  const languageSelect = document.createElement('select')
  languageSelect.id = 'ocr-language'
  languageSelect.className = 'ocr-select'
  for (const language of Object.keys(OCR_LANGUAGE_LABELS) as OcrLanguage[]) {
    const option = document.createElement('option')
    option.value = language
    option.textContent = OCR_LANGUAGE_LABELS[language]
    languageSelect.append(option)
  }
  languageSelect.value = DEFAULT_OCR_LANGUAGE
  field.append(languageLabel, languageSelect)

  const actions = document.createElement('div')
  actions.className = 'ocr-actions'
  const runButton = document.createElement('button')
  runButton.type = 'button'
  runButton.className = 'button primary ocr-run'
  runButton.textContent = 'Jalankan OCR'
  const cancelButton = document.createElement('button')
  cancelButton.type = 'button'
  cancelButton.className = 'button secondary ocr-cancel'
  cancelButton.textContent = 'Batal'
  actions.append(runButton, cancelButton)

  const progressBar = document.createElement('progress')
  progressBar.className = 'ocr-progress'
  progressBar.max = 1
  progressBar.value = 0
  progressBar.setAttribute('aria-label', 'Progres OCR')

  const status = document.createElement('p')
  status.className = 'ocr-status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.dataset.kind = 'info'

  root.append(
    heading,
    note,
    targetLine,
    field,
    actions,
    progressBar,
    status,
  )

  const abortController = new AbortController()
  let selected: OcrPanelContext = { pageLabel: null, ocrCharacterCount: null }
  let available = true
  let running = false
  let runningTargetLabel: string | null = null
  let phaseText = ''
  let statusOverride: { message: string; kind: OcrPanelMessageKind } | null = null
  let language: OcrLanguage = DEFAULT_OCR_LANGUAGE
  let destroyed = false

  function render(): void {
    if (destroyed) return

    root.hidden = !running && selected.pageLabel === null
    root.setAttribute('aria-busy', String(running))
    runButton.disabled = running || !available || selected.pageLabel === null
    languageSelect.disabled = running
    cancelButton.hidden = !running
    progressBar.hidden = !running

    if (running) {
      targetLine.textContent = `Halaman target: ${runningTargetLabel ?? 'Halaman'}`
      if (!phaseText) {
        statusOverride = null
        status.dataset.kind = 'info'
        status.textContent = `Menyiapkan OCR untuk ${runningTargetLabel ?? 'halaman'}...`
      }
      return
    }

    targetLine.textContent = selected.pageLabel
      ? `Halaman terpilih: ${selected.pageLabel}`
      : ''

    if (statusOverride) {
      status.dataset.kind = statusOverride.kind
      status.textContent = statusOverride.message
      return
    }

    if (selected.pageLabel === null) {
      status.textContent = ''
      delete status.dataset.kind
      return
    }

    status.dataset.kind = 'info'
    status.textContent =
      selected.ocrCharacterCount !== null
        ? `Teks OCR tersimpan: ${selected.ocrCharacterCount} karakter`
        : 'Belum ada teks OCR untuk halaman ini.'
  }

  languageSelect.addEventListener(
    'change',
    () => {
      const value = languageSelect.value
      if (isOcrLanguage(value)) {
        language = value
      } else {
        languageSelect.value = language
      }
    },
    { signal: abortController.signal },
  )

  runButton.addEventListener(
    'click',
    () => {
      if (runButton.disabled) return
      options.onRun(language)
    },
    { signal: abortController.signal },
  )

  cancelButton.addEventListener(
    'click',
    () => {
      if (!running) return
      options.onCancel()
    },
    { signal: abortController.signal },
  )

  function setContext(context: OcrPanelContext): void {
    if (destroyed) return
    selected = {
      pageLabel: context.pageLabel,
      ocrCharacterCount: context.ocrCharacterCount,
    }
    if (!running) statusOverride = null
    render()
  }

  function setAvailable(next: boolean): void {
    if (destroyed) return
    available = next
    render()
  }

  function getLanguage(): OcrLanguage {
    return language
  }

  function startRunning(targetLabel: string): void {
    if (destroyed) return
    running = true
    runningTargetLabel = targetLabel
    phaseText = ''
    statusOverride = null
    progressBar.value = 0
    render()
  }

  function setProgress(progress: OcrProgress): void {
    if (destroyed || !running) return
    const raw = Number.isFinite(progress.progress) ? progress.progress : 0
    const clamped = Math.min(1, Math.max(0, raw))
    const percent = Math.round(clamped * 100)
    progressBar.value = clamped
    phaseText = `${progress.message} · ${percent}%`
    status.dataset.kind = 'info'
    status.textContent = phaseText
  }

  function finishRun(message: string, kind: OcrPanelMessageKind): void {
    if (destroyed) return
    running = false
    runningTargetLabel = null
    phaseText = ''
    progressBar.value = 0
    statusOverride = { message, kind }
    render()
  }

  function reset(): void {
    if (destroyed) return
    running = false
    runningTargetLabel = null
    phaseText = ''
    progressBar.value = 0
    selected = { pageLabel: null, ocrCharacterCount: null }
    statusOverride = null
    render()
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    abortController.abort()
    root.remove()
  }

  render()

  return {
    root,
    setContext,
    setAvailable,
    getLanguage,
    startRunning,
    setProgress,
    finishRun,
    reset,
    destroy,
  }
}
