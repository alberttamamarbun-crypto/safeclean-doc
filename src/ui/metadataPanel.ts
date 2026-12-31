import {
  getMetadataBlockLabel,
  type MetadataComparison,
  type MetadataEntry,
} from '../core/metadataSummary.ts'

export const MAX_RENDERED_METADATA_ENTRIES = 100

export interface MetadataPanelOptions {
  onStrip?: () => void
}

export interface MetadataPanelController {
  root: HTMLElement
  show: () => void
  hide: () => void
  setProcessing: (processing: boolean) => void
  showComparison: (comparison: MetadataComparison) => void
  showError: (message: string) => void
  destroy: () => void
}

function createEntryItem(entry: MetadataEntry): HTMLLIElement {
  const item = document.createElement('li')
  item.className = entry.sensitive
    ? 'metadata-entry metadata-entry-sensitive'
    : 'metadata-entry'

  const label = document.createElement('span')
  label.className = 'metadata-entry-label'
  const blockLabel = getMetadataBlockLabel(entry.block)
  label.textContent = `${entry.label} (${blockLabel})`

  const value = document.createElement('span')
  value.className = 'metadata-entry-value'
  value.textContent = entry.value || '(kosong)'

  item.append(label, value)
  return item
}

function renderEntryList(
  list: HTMLUListElement,
  entries: MetadataEntry[],
): void {
  list.replaceChildren()
  if (entries.length === 0) {
    const empty = document.createElement('li')
    empty.className = 'metadata-empty'
    empty.textContent = 'Tidak ada metadata.'
    list.append(empty)
    return
  }

  const visible = entries.slice(0, MAX_RENDERED_METADATA_ENTRIES)
  for (const entry of visible) {
    list.append(createEntryItem(entry))
  }

  const remaining = entries.length - visible.length
  if (remaining > 0) {
    const more = document.createElement('li')
    more.className = 'metadata-more'
    more.textContent = `+${remaining} entri lainnya tidak ditampilkan.`
    list.append(more)
  }
}

export function createMetadataPanelController(
  options: MetadataPanelOptions = {},
): MetadataPanelController {
  const root = document.createElement('section')
  root.className = 'card metadata-panel'
  root.hidden = true
  root.setAttribute('aria-label', 'Ringkasan metadata dokumen')

  const heading = document.createElement('h2')
  heading.className = 'card-title'
  heading.textContent = 'Metadata Dokumen'

  const summary = document.createElement('p')
  summary.className = 'metadata-summary'
  summary.setAttribute('role', 'status')
  summary.setAttribute('aria-live', 'polite')

  const columns = document.createElement('div')
  columns.className = 'metadata-columns'

  const beforeSection = document.createElement('div')
  beforeSection.className = 'metadata-section'
  const beforeHeading = document.createElement('h3')
  beforeHeading.className = 'metadata-section-title'
  beforeHeading.textContent = 'Sebelum'
  const beforeList = document.createElement('ul')
  beforeList.className = 'metadata-list'
  beforeSection.append(beforeHeading, beforeList)

  const afterSection = document.createElement('div')
  afterSection.className = 'metadata-section'
  const afterHeading = document.createElement('h3')
  afterHeading.className = 'metadata-section-title'
  afterHeading.textContent = 'Sesudah'
  const afterList = document.createElement('ul')
  afterList.className = 'metadata-list'
  afterSection.append(afterHeading, afterList)

  columns.append(beforeSection, afterSection)

  const actions = document.createElement('div')
  actions.className = 'metadata-actions'
  const stripButton = document.createElement('button')
  stripButton.type = 'button'
  stripButton.className = 'button secondary metadata-strip'
  stripButton.textContent = 'Hapus Metadata'
  stripButton.hidden = true

  const abortController = new AbortController()
  let processing = false

  if (options.onStrip) {
    stripButton.addEventListener(
      'click',
      () => {
        if (processing) return
        options.onStrip?.()
      },
      { signal: abortController.signal },
    )
    actions.append(stripButton)
  }

  root.append(heading, summary, columns, actions)

  function updateProcessingState(): void {
    root.setAttribute('aria-busy', String(processing))
    stripButton.disabled = processing
  }

  function show(): void {
    root.hidden = false
  }

  function hide(): void {
    root.hidden = true
    summary.textContent = ''
    beforeList.replaceChildren()
    afterList.replaceChildren()
    stripButton.hidden = true
  }

  function setProcessing(next: boolean): void {
    processing = next
    updateProcessingState()
  }

  function showComparison(comparison: MetadataComparison): void {
    summary.textContent = comparison.summary
    summary.dataset.kind = comparison.verified ? 'success' : 'error'
    renderEntryList(beforeList, comparison.before)
    renderEntryList(afterList, comparison.after)
    stripButton.hidden = !options.onStrip || comparison.verified
    updateProcessingState()
    root.hidden = false
  }

  function showError(message: string): void {
    summary.textContent = message
    summary.dataset.kind = 'error'
    beforeList.replaceChildren()
    afterList.replaceChildren()
    stripButton.hidden = true
    root.hidden = false
  }

  function destroy(): void {
    abortController.abort()
    root.remove()
  }

  return {
    root,
    show,
    hide,
    setProcessing,
    showComparison,
    showError,
    destroy,
  }
}
