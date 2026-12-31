import type { ValidatedImageInfo } from '../core/imageValidation.ts'
import { renderWatermarkLayer } from '../core/documentWatermark.ts'
import {
  DEFAULT_WATERMARK_CONFIG,
  MAX_WATERMARK_TEXT_LENGTH,
  WATERMARK_LAYOUTS,
  WATERMARK_LIMITS,
  WATERMARK_PRESETS,
  WatermarkError,
  normalizeWatermarkConfig,
  sanitizeWatermarkText,
  validateWatermarkConfig,
  type WatermarkColor,
  type WatermarkConfig,
  type WatermarkLayout,
} from '../core/watermark.ts'

export interface WatermarkPanelOptions {
  blob: Blob
  info: ValidatedImageInfo
  sourceWasRedacted: boolean
  initialConfig?: unknown
  onSaveWithoutWatermark: () => void | Promise<void>
  onApply: (config: WatermarkConfig) => void | Promise<void>
  onCancel: () => void
}

export interface WatermarkPanelController {
  root: HTMLElement
  destroy: () => void
  setProcessing: (processing: boolean) => void
  showError: (message: string) => void
}

type WatermarkMode = 'none' | 'custom'

const PREVIEW_MAX_EDGE = 1000
let panelSequence = 0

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

function createOption(value: string, label: string): HTMLOptionElement {
  const option = document.createElement('option')
  option.value = value
  option.textContent = label
  return option
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export async function createWatermarkPanelController(
  options: WatermarkPanelOptions,
): Promise<WatermarkPanelController> {
  panelSequence += 1
  const idPrefix = `watermark-${panelSequence}`

  let previewUrl: string
  try {
    previewUrl = URL.createObjectURL(options.blob)
  } catch {
    throw new Error('Gambar tidak dapat ditampilkan di panel watermark.')
  }

  const image = new Image()
  image.decoding = 'async'
  image.alt = 'Pratinjau gambar untuk watermark'
  image.src = previewUrl

  let imageReleased = false
  const releaseImage = (): void => {
    if (imageReleased) return
    imageReleased = true
    image.removeAttribute('src')
    URL.revokeObjectURL(previewUrl)
  }

  let destroyed = false
  let processing = false
  let mode: WatermarkMode = 'none'
  let rafId: number | null = null

  try {
    await image.decode()
  } catch {
    releaseImage()
    throw new Error('Gambar tidak dapat ditampilkan di panel watermark.')
  }

  if (destroyed) {
    releaseImage()
    throw new Error('Panel watermark sudah ditutup.')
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
    throw new Error('Dimensi gambar tidak valid untuk watermark.')
  }

  const previewScale = Math.min(
    1,
    PREVIEW_MAX_EDGE / Math.max(sourceWidth, sourceHeight),
  )
  const previewWidth = Math.max(1, Math.round(sourceWidth * previewScale))
  const previewHeight = Math.max(1, Math.round(sourceHeight * previewScale))

  const initialConfig = normalizeWatermarkConfig(
    options.initialConfig ?? DEFAULT_WATERMARK_CONFIG,
  )
  let layout: WatermarkLayout = initialConfig.layout
  const listeners = new AbortController()

  const root = document.createElement('section')
  root.className = 'card watermark-panel'
  root.setAttribute('aria-label', 'Watermark dokumen')

  const title = document.createElement('h2')
  title.className = 'card-title'
  title.textContent = 'Watermark Dokumen'

  const note = document.createElement('p')
  note.className = 'watermark-note'
  note.textContent =
    'Tambahkan teks keamanan milik Anda ke dalam piksel gambar. Tidak ada watermark merek aplikasi.' +
    (options.sourceWasRedacted
      ? ' Hasil sensor dipertahankan sebagai PNG lossless.'
      : '')

  const modeGroup = document.createElement('div')
  modeGroup.className = 'watermark-mode-group'
  modeGroup.setAttribute('role', 'group')
  modeGroup.setAttribute('aria-label', 'Pilihan watermark')

  const noneButton = createButton(
    'Tanpa Watermark',
    'button secondary watermark-mode-button',
  )
  noneButton.setAttribute('aria-pressed', 'true')
  const customButton = createButton(
    'Pakai Watermark',
    'button secondary watermark-mode-button',
  )
  customButton.setAttribute('aria-pressed', 'false')
  modeGroup.append(noneButton, customButton)

  const previewShell = document.createElement('div')
  previewShell.className = 'watermark-preview-shell'

  const canvas = document.createElement('canvas')
  canvas.className = 'watermark-preview-canvas'
  canvas.width = previewWidth
  canvas.height = previewHeight
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Pratinjau dokumen dengan watermark')
  previewShell.append(canvas)

  const previewContext = canvas.getContext('2d')
  if (!previewContext) {
    releaseImage()
    throw new Error('Kanvas pratinjau tidak tersedia di browser ini.')
  }
  const previewCtx: CanvasRenderingContext2D = previewContext

  const customize = document.createElement('div')
  customize.className = 'watermark-customize'
  customize.hidden = true

  const textLabel = document.createElement('label')
  textLabel.className = 'watermark-field-label'
  textLabel.htmlFor = `${idPrefix}-text`
  textLabel.textContent = 'Teks Watermark'

  const textInput = document.createElement('input')
  textInput.id = `${idPrefix}-text`
  textInput.className = 'watermark-text-input'
  textInput.type = 'text'
  textInput.maxLength = MAX_WATERMARK_TEXT_LENGTH
  textInput.autocomplete = 'off'
  textInput.value = initialConfig.text
  textInput.placeholder = 'Contoh: HANYA UNTUK VERIFIKASI'

  const textHint = document.createElement('p')
  textHint.className = 'watermark-hint'
  textHint.textContent = `Maksimal ${MAX_WATERMARK_TEXT_LENGTH} karakter. Teks tidak dimasukkan ke nama file atau log.`

  const presetGroup = document.createElement('div')
  presetGroup.className = 'watermark-presets'
  presetGroup.setAttribute('role', 'group')
  presetGroup.setAttribute('aria-label', 'Preset teks watermark')
  for (const preset of WATERMARK_PRESETS) {
    const presetButton = createButton(
      preset.label,
      'button secondary watermark-preset-button',
    )
    presetButton.dataset.preset = preset.id
    presetButton.addEventListener(
      'click',
      () => {
        if (destroyed || processing) return
        textInput.value = preset.text
        clearError()
        scheduleRedraw()
      },
      { signal: listeners.signal },
    )
    presetGroup.append(presetButton)
  }

  const sliders = document.createElement('div')
  sliders.className = 'watermark-sliders'

  function createSlider(
    id: string,
    labelText: string,
    min: number,
    max: number,
    step: number,
    value: number,
  ): {
    wrapper: HTMLElement
    input: HTMLInputElement
    output: HTMLOutputElement
  } {
    const wrapper = document.createElement('div')
    wrapper.className = 'watermark-slider'

    const label = document.createElement('label')
    label.className = 'watermark-field-label'
    label.htmlFor = id
    label.textContent = labelText

    const output = document.createElement('output')
    output.className = 'watermark-slider-value'
    output.htmlFor = id

    const input = document.createElement('input')
    input.id = id
    input.className = 'watermark-range'
    input.type = 'range'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.value = String(value)

    wrapper.append(label, output, input)
    return { wrapper, input, output }
  }

  const opacitySlider = createSlider(
    `${idPrefix}-opacity`,
    'Transparansi',
    WATERMARK_LIMITS.opacity.min,
    WATERMARK_LIMITS.opacity.max,
    0.01,
    initialConfig.opacity,
  )
  const angleSlider = createSlider(
    `${idPrefix}-angle`,
    'Sudut Kemiringan',
    WATERMARK_LIMITS.angleDeg.min,
    WATERMARK_LIMITS.angleDeg.max,
    1,
    initialConfig.angleDeg,
  )
  const scaleSlider = createSlider(
    `${idPrefix}-scale`,
    'Ukuran Teks',
    WATERMARK_LIMITS.scale.min,
    WATERMARK_LIMITS.scale.max,
    0.05,
    initialConfig.scale,
  )
  sliders.append(
    opacitySlider.wrapper,
    angleSlider.wrapper,
    scaleSlider.wrapper,
  )

  const layoutGroup = document.createElement('div')
  layoutGroup.className = 'watermark-layout-group'
  layoutGroup.setAttribute('role', 'group')
  layoutGroup.setAttribute('aria-label', 'Pola watermark')

  const layoutLabel = document.createElement('span')
  layoutLabel.className = 'watermark-field-label'
  layoutLabel.textContent = 'Pola Watermark'

  const layoutButtons = new Map<WatermarkLayout, HTMLButtonElement>()
  const layoutLabels: Record<WatermarkLayout, string> = {
    tiled: 'Pola Penuh (Tiling)',
    center: 'Tengah',
  }
  for (const option of WATERMARK_LAYOUTS) {
    const button = createButton(
      layoutLabels[option],
      'button secondary watermark-option-button',
    )
    button.dataset.layout = option
    button.setAttribute('aria-pressed', String(option === layout))
    button.addEventListener(
      'click',
      () => {
        if (destroyed || processing) return
        layout = option
        updateLayoutButtons()
        clearError()
        scheduleRedraw()
      },
      { signal: listeners.signal },
    )
    layoutButtons.set(option, button)
    layoutGroup.append(button)
  }

  const colorField = document.createElement('div')
  colorField.className = 'watermark-color-field'

  const colorLabel = document.createElement('label')
  colorLabel.className = 'watermark-field-label'
  colorLabel.htmlFor = `${idPrefix}-color`
  colorLabel.textContent = 'Warna Watermark'

  const colorSelect = document.createElement('select')
  colorSelect.id = `${idPrefix}-color`
  colorSelect.className = 'watermark-select'
  colorSelect.append(
    createOption('dark', 'Gelap'),
    createOption('light', 'Terang'),
    createOption('gray', 'Abu-abu'),
  )
  colorSelect.value = initialConfig.color
  colorField.append(colorLabel, colorSelect)

  customize.append(
    textLabel,
    textInput,
    textHint,
    presetGroup,
    sliders,
    layoutLabel,
    layoutGroup,
    colorField,
  )

  const actions = document.createElement('div')
  actions.className = 'watermark-actions'

  const primaryButton = createButton(
    'Simpan Tanpa Watermark',
    'button primary watermark-primary',
  )
  const cancelButton = createButton(
    'Batal',
    'button secondary watermark-cancel',
  )
  actions.append(primaryButton, cancelButton)

  const feedback = document.createElement('p')
  feedback.className = 'watermark-feedback'
  feedback.setAttribute('role', 'alert')
  feedback.hidden = true

  root.append(
    title,
    note,
    modeGroup,
    previewShell,
    customize,
    actions,
    feedback,
  )

  function updateSliderLabels(): void {
    const opacity = clampNumber(
      Number(opacitySlider.input.value),
      WATERMARK_LIMITS.opacity.min,
      WATERMARK_LIMITS.opacity.max,
    )
    const angle = clampNumber(
      Number(angleSlider.input.value),
      WATERMARK_LIMITS.angleDeg.min,
      WATERMARK_LIMITS.angleDeg.max,
    )
    const scale = clampNumber(
      Number(scaleSlider.input.value),
      WATERMARK_LIMITS.scale.min,
      WATERMARK_LIMITS.scale.max,
    )
    opacitySlider.output.textContent = `${Math.round(opacity * 100)}%`
    angleSlider.output.textContent = `${Math.round(angle)} derajat`
    scaleSlider.output.textContent = `${scale.toFixed(2)} kali`
  }

  function updateLayoutButtons(): void {
    for (const [option, button] of layoutButtons) {
      button.setAttribute('aria-pressed', String(option === layout))
    }
  }

  function updateModeUI(): void {
    const custom = mode === 'custom'
    noneButton.setAttribute('aria-pressed', String(!custom))
    customButton.setAttribute('aria-pressed', String(custom))
    customize.hidden = !custom
    primaryButton.textContent = processing
      ? custom
        ? 'Memproses...'
        : 'Menyimpan...'
      : custom
        ? 'Terapkan Watermark'
        : 'Simpan Tanpa Watermark'
  }

  function updateControls(): void {
    root.setAttribute('aria-busy', String(processing))
    noneButton.disabled = processing
    customButton.disabled = processing
    textInput.disabled = processing
    opacitySlider.input.disabled = processing
    angleSlider.input.disabled = processing
    scaleSlider.input.disabled = processing
    colorSelect.disabled = processing
    for (const button of presetGroup.querySelectorAll('button')) {
      button.disabled = processing
    }
    for (const button of layoutButtons.values()) {
      button.disabled = processing
    }
    primaryButton.disabled = processing
    cancelButton.disabled = processing
    updateModeUI()
  }

  function clearError(): void {
    feedback.hidden = true
    feedback.textContent = ''
  }

  function showError(message: string): void {
    feedback.textContent = message
    feedback.hidden = false
  }

  function readConfig(requireText: boolean): WatermarkConfig {
    return validateWatermarkConfig(
      {
        text: sanitizeWatermarkText(textInput.value),
        opacity: Number(opacitySlider.input.value),
        angleDeg: Number(angleSlider.input.value),
        scale: Number(scaleSlider.input.value),
        layout,
        color: colorSelect.value as WatermarkColor,
      },
      { requireText },
    )
  }

  function drawPreview(): void {
    if (destroyed) return
    previewCtx.fillStyle = '#ffffff'
    previewCtx.fillRect(0, 0, previewWidth, previewHeight)
    previewCtx.drawImage(image, 0, 0, previewWidth, previewHeight)

    if (mode !== 'custom') return

    let config: WatermarkConfig
    try {
      config = readConfig(false)
    } catch (error) {
      showError(
        getErrorMessage(error, 'Konfigurasi watermark tidak valid.'),
      )
      return
    }
    if (!config.text) return

    try {
      renderWatermarkLayer(previewCtx, previewWidth, previewHeight, config)
    } catch (error) {
      showError(
        getErrorMessage(error, 'Pratinjau watermark tidak dapat digambar.'),
      )
    }
  }

  function scheduleRedraw(): void {
    if (destroyed) return
    if (typeof requestAnimationFrame !== 'function') {
      drawPreview()
      return
    }
    if (rafId !== null) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      if (destroyed) return
      drawPreview()
    })
  }

  function setProcessing(next: boolean): void {
    if (destroyed) return
    processing = next
    updateControls()
  }

  async function runAction(
    action: () => void | Promise<void>,
    fallbackMessage: string,
  ): Promise<void> {
    if (destroyed || processing) return
    processing = true
    clearError()
    updateControls()
    try {
      await action()
    } catch (error) {
      if (!destroyed) {
        showError(getErrorMessage(error, fallbackMessage))
      }
    } finally {
      if (!destroyed) {
        processing = false
        updateControls()
      }
    }
  }

  noneButton.addEventListener(
    'click',
    () => {
      if (destroyed || processing) return
      mode = 'none'
      clearError()
      updateControls()
      scheduleRedraw()
    },
    { signal: listeners.signal },
  )

  customButton.addEventListener(
    'click',
    () => {
      if (destroyed || processing) return
      mode = 'custom'
      clearError()
      updateControls()
      scheduleRedraw()
    },
    { signal: listeners.signal },
  )

  textInput.addEventListener(
    'input',
    () => {
      if (destroyed || processing) return
      clearError()
      scheduleRedraw()
    },
    { signal: listeners.signal },
  )

  for (const slider of [opacitySlider, angleSlider, scaleSlider]) {
    slider.input.addEventListener(
      'input',
      () => {
        if (destroyed || processing) return
        updateSliderLabels()
        clearError()
        scheduleRedraw()
      },
      { signal: listeners.signal },
    )
  }

  colorSelect.addEventListener(
    'change',
    () => {
      if (destroyed || processing) return
      clearError()
      scheduleRedraw()
    },
    { signal: listeners.signal },
  )

  primaryButton.addEventListener(
    'click',
    () => {
      if (destroyed || processing) return
      if (mode === 'none') {
        void runAction(
          () => options.onSaveWithoutWatermark(),
          'Gagal menyimpan halaman tanpa watermark.',
        )
        return
      }

      let config: WatermarkConfig
      try {
        config = readConfig(true)
        textInput.value = config.text
      } catch (error) {
        if (error instanceof WatermarkError && error.code === 'EMPTY_TEXT') {
          showError(error.message)
        } else {
          showError(
            getErrorMessage(error, 'Konfigurasi watermark tidak valid.'),
          )
        }
        textInput.focus()
        return
      }

      void runAction(
        () => options.onApply(config),
        'Watermark gagal diterapkan. Coba lagi.',
      )
    },
    { signal: listeners.signal },
  )

  cancelButton.addEventListener(
    'click',
    () => {
      if (destroyed || processing) return
      clearError()
      options.onCancel()
    },
    { signal: listeners.signal },
  )

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    rafId = null
    listeners.abort()
    releaseImage()
    canvas.width = 0
    canvas.height = 0
    root.remove()
  }

  updateSliderLabels()
  updateLayoutButtons()
  updateControls()
  drawPreview()

  return {
    root,
    destroy,
    setProcessing,
    showError,
  }
}
