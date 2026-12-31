import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import ocrSource from '../../src/core/ocr.ts?raw'
import ocrPanelSource from '../../src/ui/ocrPanel.ts?raw'
import mainSource from '../../src/main.ts?raw'

const styleSource = new TextDecoder().decode(
  readFileSync(new URL('../../src/style.css', import.meta.url)),
)

const allSourceFiles = import.meta.glob('../../src/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const FORBIDDEN_PATTERNS = [
  /innerHTML/,
  /outerHTML/,
  /insertAdjacentHTML/,
  /document\.write/,
  /setAttribute\s*\(\s*['"]style/,
  /crypto-js/,
  /console\./,
  /localStorage/,
  /sessionStorage/,
  /indexedDB/i,
]

const ALLOWED_EXTERNAL_URLS = new Set(['http://www.w3.org/2000/svg'])

function sliceBetween(
  source: string,
  startMarker: string,
  endMarker?: string,
): string {
  const start = source.indexOf(startMarker)
  expect(start).toBeGreaterThanOrEqual(0)
  if (endMarker === undefined) return source.slice(start)
  const end = source.indexOf(endMarker, start + startMarker.length)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

function expectHookBefore(
  source: string,
  hook: string,
  mutation: string,
): void {
  const hookIndex = source.indexOf(hook)
  const mutationIndex = source.indexOf(mutation)
  expect(hookIndex).toBeGreaterThanOrEqual(0)
  expect(mutationIndex).toBeGreaterThanOrEqual(0)
  expect(hookIndex).toBeLessThan(mutationIndex)
}

describe('audit statis OCR', () => {
  it('memuat semua modul src untuk audit', () => {
    expect(Object.keys(allSourceFiles).length).toBeGreaterThan(10)
    expect(allSourceFiles['../../src/core/ocr.ts']).toBe(ocrSource)
    expect(allSourceFiles['../../src/ui/ocrPanel.ts']).toBe(ocrPanelSource)
  })

  it('bebas API HTML terlarang, console, storage, crypto-js, dan URL eksternal', () => {
    for (const [file, source] of Object.entries(allSourceFiles)) {
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(source, `${file} cocok dengan ${pattern}`).not.toMatch(pattern)
      }
      const urls = source.match(/https?:\/\/[^\s'"`)]+/g) ?? []
      for (const url of urls) {
        expect(ALLOWED_EXTERNAL_URLS.has(url), `${file}: ${url}`).toBe(true)
      }
    }
  })

  it('memakai dynamic import dan opsi lokal eksplisit tanpa fallback CDN', () => {
    expect(ocrSource).toContain("await import('tesseract.js')")
    expect(ocrSource).not.toMatch(/from\s+['"]tesseract\.js['"]/)
    expect(ocrSource).toContain("OCR_WORKER_PATH = '/ocr/worker.min.js'")
    expect(ocrSource).toContain(
      "OCR_CORE_PATH = '/ocr/tesseract-core-lstm.js'",
    )
    expect(ocrSource).toContain("OCR_LANG_PATH = '/ocr'")
    expect(ocrSource).toContain('workerPath: OCR_WORKER_PATH')
    expect(ocrSource).toContain('corePath: OCR_CORE_PATH')
    expect(ocrSource).toContain('langPath: OCR_LANG_PATH')
    expect(ocrSource).toContain('gzip: true')
    expect(ocrSource).toContain('workerBlobURL: false')
    expect(ocrSource).toContain("cacheMethod: 'none'")
    expect(ocrSource).toContain('tesseract.OEM.LSTM_ONLY')
    expect(ocrSource).toContain('errorHandler: () => undefined')
    expect(ocrSource).not.toContain('http://')
    expect(ocrSource).not.toContain('https://')
  })

  it('menjaga UI OCR aman, konteks target jelas, dan Batal tetap aktif', () => {
    expect(ocrPanelSource).toContain('textContent')
    expect(ocrPanelSource).toContain('OCR Halaman')
    expect(ocrPanelSource).toContain('Jalankan OCR')
    expect(ocrPanelSource).toContain("cancelButton.textContent = 'Batal'")
    expect(ocrPanelSource).toContain('Halaman target:')
    expect(ocrPanelSource).toContain('Halaman terpilih:')
    expect(ocrPanelSource).toContain('Teks OCR tersimpan:')
    expect(ocrPanelSource).toContain('karakter')
    expect(ocrPanelSource).toContain(
      'Belum ada teks OCR untuk halaman ini.',
    )
    expect(ocrPanelSource).not.toMatch(/cancelButton\.disabled/)
    expect(ocrPanelSource).not.toContain('page.ocrText')
    expect(styleSource).toMatch(
      /\.ocr-run,\s*\.ocr-cancel\s*\{[^}]*min-height:\s*44px/s,
    )
  })

  it('memasang hook OCR pada semua titik mutasi halaman di main', () => {
    const saveBody = sliceBetween(
      mainSource,
      'function handleSavePage',
      'async function openRedactionEditor',
    )
    expectHookBefore(
      saveBody,
      'ocrQueue.cancelPage',
      'session.pages[existingIndex] = page',
    )
    expectHookBefore(
      saveBody,
      'clearPageOcrText',
      'session.pages[existingIndex] = page',
    )

    const redactionBody = sliceBetween(
      mainSource,
      'async function handleApplyRedaction',
      'interface WatermarkPanelTarget',
    )
    expectHookBefore(
      redactionBody,
      'ocrQueue.cancelPage',
      'session.pages[existingIndex] = page',
    )
    expectHookBefore(
      redactionBody,
      'clearPageOcrText',
      'session.pages[existingIndex] = page',
    )

    const watermarkBody = sliceBetween(
      mainSource,
      'async function handleApplyWatermark',
      'function handleCancelEditor',
    )
    expectHookBefore(
      watermarkBody,
      'ocrQueue.cancelPage',
      'page.blob = watermarked.blob',
    )
    expectHookBefore(
      watermarkBody,
      'clearPageOcrText',
      'page.blob = watermarked.blob',
    )

    const deleteBody = sliceBetween(
      mainSource,
      'function handleDeletePage',
      'function setCameraActive',
    )
    expectHookBefore(
      deleteBody,
      'ocrQueue.cancelPage',
      'removePageFromSession',
    )
    expectHookBefore(
      deleteBody,
      'clearPageOcrText',
      'syncPageList()',
    )

    const resetBody = sliceBetween(
      mainSource,
      'function resetWholeSession',
      'resetButton.addEventListener',
    )
    expectHookBefore(
      resetBody,
      'ocrQueue.cancel()',
      'session = createDocumentSession',
    )
    expectHookBefore(
      resetBody,
      'clearSessionOcrText',
      'session = createDocumentSession',
    )

    const pagehideBody = sliceBetween(mainSource, "'pagehide'")
    expectHookBefore(
      pagehideBody,
      'ocrQueue.cancel()',
      'session.pages.length = 0',
    )
    expectHookBefore(
      pagehideBody,
      'clearSessionOcrText',
      'session.pages.length = 0',
    )
    expect(pagehideBody).toContain('ocrPanel.destroy()')

    const blobAssignments = mainSource.match(/\.blob\s*=/g) ?? []
    expect(blobAssignments).toHaveLength(1)
    const pageReplacements =
      mainSource.match(/session\.pages\[existingIndex\] = page/g) ?? []
    expect(pageReplacements).toHaveLength(2)
  })
})
