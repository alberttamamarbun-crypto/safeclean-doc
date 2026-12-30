import {
  DOCUMENT_FILTERS,
  DOCUMENT_FILTER_LABELS,
  type DocumentFilter,
} from '../core/imageFilters.ts'

export interface FilterPanelOptions {
  initialFilter?: DocumentFilter
  onSelect: (filter: DocumentFilter) => void
  onSave: () => void
}

export interface FilterPanelController {
  root: HTMLElement
  show: () => void
  hide: () => void
  getSelected: () => DocumentFilter
  setSelected: (filter: DocumentFilter) => void
  setProcessing: (processing: boolean) => void
  setReady: (ready: boolean) => void
  destroy: () => void
}

function isDocumentFilter(value: string): value is DocumentFilter {
  return (DOCUMENT_FILTERS as readonly string[]).includes(value)
}

export function createFilterPanelController(
  options: FilterPanelOptions,
): FilterPanelController {
  const root = document.createElement('section')
  root.className = 'card filter-panel'
  root.hidden = true
  root.setAttribute('aria-label', 'Filter dokumen')

  const title = document.createElement('h2')
  title.className = 'card-title'
  title.textContent = 'Filter Dokumen'

  const note = document.createElement('p')
  note.className = 'filter-note'
  note.textContent =
    'Pilih tampilan yang paling jelas. Pratinjau dan hasil simpan tetap diproses di perangkat Anda.'

  const group = document.createElement('div')
  group.className = 'filter-options'
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', 'Pilihan filter dokumen')

  const abortController = new AbortController()
  const buttons = new Map<DocumentFilter, HTMLButtonElement>()
  let selected: DocumentFilter = 'original'
  let processing = false
  let ready = false

  for (const filter of DOCUMENT_FILTERS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'button secondary filter-option'
    button.dataset.filter = filter
    button.textContent = DOCUMENT_FILTER_LABELS[filter]
    button.setAttribute('aria-pressed', 'false')
    button.addEventListener(
      'click',
      () => {
        setSelected(filter)
        options.onSelect(filter)
      },
      { signal: abortController.signal },
    )
    buttons.set(filter, button)
    group.append(button)
  }

  const actions = document.createElement('div')
  actions.className = 'filter-actions'

  const saveButton = document.createElement('button')
  saveButton.type = 'button'
  saveButton.className = 'button primary filter-save'
  saveButton.textContent = 'Simpan Halaman'
  saveButton.disabled = true
  saveButton.addEventListener(
    'click',
    () => {
      if (saveButton.disabled) return
      options.onSave()
    },
    { signal: abortController.signal },
  )
  actions.append(saveButton)

  root.append(title, note, group, actions)

  function render(): void {
    for (const [filter, button] of buttons) {
      button.setAttribute('aria-pressed', String(filter === selected))
    }
    root.setAttribute('aria-busy', String(processing))
    saveButton.disabled = processing || !ready
  }

  function setSelected(filter: DocumentFilter): void {
    if (!isDocumentFilter(filter)) return
    selected = filter
    render()
  }

  function setProcessing(next: boolean): void {
    processing = next
    render()
  }

  function setReady(next: boolean): void {
    ready = next
    render()
  }

  if (options.initialFilter && isDocumentFilter(options.initialFilter)) {
    selected = options.initialFilter
  }
  render()

  return {
    root,
    show: () => {
      root.hidden = false
    },
    hide: () => {
      root.hidden = true
    },
    getSelected: () => selected,
    setSelected,
    setProcessing,
    setReady,
    destroy: () => {
      abortController.abort()
      buttons.clear()
      root.remove()
    },
  }
}
