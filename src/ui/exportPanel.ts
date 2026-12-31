import {
  EXPORT_PRESET_LABELS,
  getPresetTargetBytes,
} from '../core/compression.ts'
import { validatePdfPassword } from '../core/pdfEncryption.ts'
import type { ExportPreset } from '../core/session.ts'

const PRESET_ORDER: readonly ExportPreset[] = [
  'original',
  '200KB',
  '500KB',
  '1MB',
]

export type ExportFormat = 'pdf' | 'jpg'

export interface ExportRequest {
  format: ExportFormat
  preset: ExportPreset
  password?: string
}

export interface ExportPanelContext {
  pageCount: number
  selectedPageLabel: string | null
  preset: ExportPreset
}

export interface ExportPanelOptions {
  onExport: (request: ExportRequest) => void
  onCancel: () => void
  onPresetChange?: (preset: ExportPreset) => void
}

export interface ExportPanelController {
  root: HTMLElement
  show: () => void
  hide: () => void
  reset: () => void
  setBusy: (busy: boolean) => void
  setContext: (context: ExportPanelContext) => void
  setPreset: (preset: ExportPreset) => void
  clearPasswords: () => void
  setMessage: (message: string, kind: 'info' | 'error' | 'success' | 'warning') => void
  destroy: () => void
}

export interface PasswordPairValidation {
  ok: boolean
  message?: string
}

export function validateExportPasswordPair(
  password: string,
  confirmation: string,
): PasswordPairValidation {
  const validation = validatePdfPassword(password)
  if (!validation.ok) return validation
  if (password !== confirmation) {
    return { ok: false, message: 'Konfirmasi password tidak cocok.' }
  }
  return { ok: true }
}

function isExportPreset(value: string): value is ExportPreset {
  return (PRESET_ORDER as readonly string[]).includes(value)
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

function createFormatOption(
  value: ExportFormat,
  label: string,
  checked: boolean,
): { label: HTMLLabelElement; input: HTMLInputElement } {
  const wrapper = document.createElement('label')
  wrapper.className = 'export-format-option'
  const input = document.createElement('input')
  input.type = 'radio'
  input.name = 'export-format'
  input.value = value
  input.checked = checked
  const text = createTextElement('span', 'export-format-label', label)
  wrapper.append(input, text)
  return { label: wrapper, input }
}

export function createExportPanelController(
  options: ExportPanelOptions,
): ExportPanelController {
  const root = createTextElement('section', 'card export-panel')
  root.hidden = true
  root.setAttribute('aria-label', 'Panel ekspor dokumen')

  const heading = createTextElement('h2', 'card-title', 'Ekspor Dokumen')
  const form = document.createElement('form')
  form.className = 'export-form'
  form.noValidate = true

  const fields = document.createElement('fieldset')
  fields.className = 'export-fields'

  const formatLegend = createTextElement('legend', 'export-legend', 'Format')
  const formatOptions = document.createElement('div')
  formatOptions.className = 'export-format-options'
  const pdfOption = createFormatOption('pdf', 'PDF (semua halaman)', true)
  const jpgOption = createFormatOption('jpg', 'JPG (halaman terpilih)', false)
  formatOptions.append(pdfOption.label, jpgOption.label)

  const contextNote = createTextElement('p', 'export-context-note')

  const presetField = document.createElement('div')
  presetField.className = 'export-field'
  const presetLabel = createTextElement('label', 'export-field-label', 'Target ukuran')
  presetLabel.htmlFor = 'export-preset'
  const presetSelect = document.createElement('select')
  presetSelect.id = 'export-preset'
  presetSelect.className = 'export-select'
  for (const preset of PRESET_ORDER) {
    const option = document.createElement('option')
    option.value = preset
    option.textContent = EXPORT_PRESET_LABELS[preset]
    presetSelect.append(option)
  }
  presetField.append(presetLabel, presetSelect)

  const encryptionLabel = document.createElement('label')
  encryptionLabel.className = 'export-checkbox-label'
  const encryptionToggle = document.createElement('input')
  encryptionToggle.type = 'checkbox'
  encryptionToggle.className = 'export-checkbox'
  const encryptionText = createTextElement(
    'span',
    'export-checkbox-text',
    'Enkripsi PDF dengan password (AES-256)',
  )
  encryptionLabel.append(encryptionToggle, encryptionText)

  const passwordGroup = document.createElement('div')
  passwordGroup.className = 'export-password-group'
  passwordGroup.hidden = true

  const passwordField = document.createElement('div')
  passwordField.className = 'export-field'
  const passwordLabel = createTextElement('label', 'export-field-label', 'Password PDF')
  passwordLabel.htmlFor = 'export-password'
  const passwordInput = document.createElement('input')
  passwordInput.id = 'export-password'
  passwordInput.className = 'export-input'
  passwordInput.type = 'password'
  passwordInput.autocomplete = 'new-password'
  passwordInput.spellcheck = false
  passwordInput.maxLength = 127
  passwordField.append(passwordLabel, passwordInput)

  const confirmField = document.createElement('div')
  confirmField.className = 'export-field'
  const confirmLabel = createTextElement(
    'label',
    'export-field-label',
    'Konfirmasi password',
  )
  confirmLabel.htmlFor = 'export-password-confirm'
  const confirmInput = document.createElement('input')
  confirmInput.id = 'export-password-confirm'
  confirmInput.className = 'export-input'
  confirmInput.type = 'password'
  confirmInput.autocomplete = 'new-password'
  confirmInput.spellcheck = false
  confirmInput.maxLength = 127
  confirmField.append(confirmLabel, confirmInput)

  const passwordError = createTextElement('p', 'export-password-error')
  passwordError.hidden = true
  passwordError.setAttribute('role', 'alert')
  const passwordHint = createTextElement(
    'p',
    'export-password-hint',
    'Gunakan ASCII printable (0x20–0x7E), maksimal 127 karakter. Password tidak disimpan.',
  )
  passwordGroup.append(
    passwordField,
    confirmField,
    passwordHint,
    passwordError,
  )

  fields.append(
    formatLegend,
    formatOptions,
    contextNote,
    presetField,
    encryptionLabel,
    passwordGroup,
  )

  const message = createTextElement('p', 'export-panel-message')
  message.hidden = true
  message.setAttribute('role', 'status')

  const actions = document.createElement('div')
  actions.className = 'export-actions'
  const exportButton = document.createElement('button')
  exportButton.type = 'submit'
  exportButton.className = 'button primary export-submit'
  exportButton.textContent = 'Ekspor PDF'
  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'button secondary export-close'
  closeButton.textContent = 'Tutup'
  actions.append(exportButton, closeButton)

  form.append(fields, message, actions)
  root.append(heading, form)

  const listeners = new AbortController()
  let busy = false
  let pageCount = 0
  let selectedPageLabel: string | null = null

  function getFormat(): ExportFormat {
    return jpgOption.input.checked ? 'jpg' : 'pdf'
  }

  function getPreset(): ExportPreset {
    return isExportPreset(presetSelect.value) ? presetSelect.value : 'original'
  }

  function hidePasswordError(): void {
    passwordError.textContent = ''
    passwordError.hidden = true
    passwordInput.removeAttribute('aria-invalid')
    confirmInput.removeAttribute('aria-invalid')
  }

  function showPasswordError(text: string): void {
    passwordError.textContent = text
    passwordError.hidden = false
  }

  function clearPasswords(): void {
    passwordInput.value = ''
    confirmInput.value = ''
    hidePasswordError()
  }

  function syncPasswordVisibility(): void {
    const isPdf = getFormat() === 'pdf'
    encryptionToggle.disabled = !isPdf
    if (!isPdf) encryptionToggle.checked = false
    passwordGroup.hidden = !isPdf || !encryptionToggle.checked
  }

  function updateContextNote(): void {
    if (getFormat() === 'jpg') {
      contextNote.textContent = selectedPageLabel
        ? `JPG hanya untuk ${selectedPageLabel}.`
        : 'Pilih halaman terlebih dahulu untuk ekspor JPG.'
      return
    }
    contextNote.textContent =
      pageCount > 0
        ? `PDF berisi ${pageCount} halaman. Enkripsi password opsional.`
        : 'Belum ada halaman untuk diekspor.'
  }

  function updateState(): void {
    const canExport =
      pageCount > 0 &&
      (getFormat() === 'pdf' || selectedPageLabel !== null)
    fields.disabled = busy
    exportButton.disabled = busy || !canExport
    exportButton.textContent = busy
      ? 'Memproses...'
      : getFormat() === 'jpg'
        ? 'Ekspor JPG'
        : 'Ekspor PDF'
    exportButton.setAttribute('aria-busy', String(busy))
    closeButton.textContent = busy ? 'Batal' : 'Tutup'
    root.setAttribute('aria-busy', String(busy))
  }

  function syncJpgAvailability(): void {
    jpgOption.input.disabled = selectedPageLabel === null
    if (selectedPageLabel === null && jpgOption.input.checked) {
      pdfOption.input.checked = true
      jpgOption.input.checked = false
      clearPasswords()
      syncPasswordVisibility()
    }
  }

  function setPreset(preset: ExportPreset): void {
    if (!isExportPreset(preset)) return
    presetSelect.value = preset
  }

  function setContext(context: ExportPanelContext): void {
    pageCount = context.pageCount
    selectedPageLabel = context.selectedPageLabel
    setPreset(context.preset)
    syncJpgAvailability()
    updateContextNote()
    updateState()
  }

  function reset(): void {
    busy = false
    pdfOption.input.checked = true
    jpgOption.input.checked = false
    encryptionToggle.checked = false
    clearPasswords()
    syncPasswordVisibility()
    presetSelect.value = 'original'
    message.textContent = ''
    message.hidden = true
    updateContextNote()
    updateState()
    root.hidden = true
  }

  formatOptions.addEventListener(
    'change',
    () => {
      if (busy) return
      clearPasswords()
      syncPasswordVisibility()
      updateContextNote()
      updateState()
    },
    { signal: listeners.signal },
  )

  presetSelect.addEventListener(
    'change',
    () => {
      const preset = getPreset()
      options.onPresetChange?.(preset)
    },
    { signal: listeners.signal },
  )

  encryptionToggle.addEventListener(
    'change',
    () => {
      if (busy) return
      if (!encryptionToggle.checked) clearPasswords()
      syncPasswordVisibility()
    },
    { signal: listeners.signal },
  )

  passwordInput.addEventListener(
    'input',
    () => {
      hidePasswordError()
    },
    { signal: listeners.signal },
  )

  confirmInput.addEventListener(
    'input',
    () => {
      hidePasswordError()
    },
    { signal: listeners.signal },
  )

  form.addEventListener(
    'submit',
    (event) => {
      event.preventDefault()
      if (busy) return
      if (
        pageCount === 0 ||
        (getFormat() === 'jpg' && selectedPageLabel === null)
      ) {
        return
      }

      const format = getFormat()
      const preset = getPreset()
      if (preset !== 'original' && getPresetTargetBytes(preset) === null) {
        return
      }

      let password: string | undefined
      if (format === 'pdf' && encryptionToggle.checked) {
        const validation = validateExportPasswordPair(
          passwordInput.value,
          confirmInput.value,
        )
        if (!validation.ok) {
          const invalidMessage =
            validation.message ?? 'Password PDF tidak valid.'
          showPasswordError(invalidMessage)
          if (validatePdfPassword(passwordInput.value).ok) {
            confirmInput.setAttribute('aria-invalid', 'true')
            confirmInput.focus()
          } else {
            passwordInput.setAttribute('aria-invalid', 'true')
            passwordInput.focus()
          }
          return
        }
        password = passwordInput.value
      }

      clearPasswords()
      options.onExport({ format, preset, password })
    },
    { signal: listeners.signal },
  )

  closeButton.addEventListener(
    'click',
    () => {
      options.onCancel()
    },
    { signal: listeners.signal },
  )

  function setMessage(
    text: string,
    kind: 'info' | 'error' | 'success' | 'warning',
  ): void {
    message.textContent = text
    message.dataset.kind = kind
    message.hidden = text.length === 0
  }

  function setBusy(next: boolean): void {
    busy = next
    updateState()
  }

  syncPasswordVisibility()
  updateContextNote()
  updateState()

  return {
    root,
    show: () => {
      root.hidden = false
    },
    hide: () => {
      root.hidden = true
    },
    reset,
    setBusy,
    setContext,
    setPreset,
    clearPasswords,
    setMessage,
    destroy: () => {
      listeners.abort()
      clearPasswords()
      root.remove()
    },
  }
}
