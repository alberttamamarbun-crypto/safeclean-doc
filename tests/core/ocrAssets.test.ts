import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

const OCR_DIR = new URL('../../public/ocr/', import.meta.url)
const README_URL = new URL('README.md', OCR_DIR)

const ASSET_FILES = [
  'worker.min.js',
  'tesseract-core-lstm.js',
  'tesseract-core-lstm.wasm',
  'eng.traineddata.gz',
  'ind.traineddata.gz',
] as const

const NODE_MODULE_SOURCES = [
  {
    asset: 'worker.min.js',
    source: new URL(
      '../../node_modules/tesseract.js/dist/worker.min.js',
      import.meta.url,
    ),
  },
  {
    asset: 'tesseract-core-lstm.js',
    source: new URL(
      '../../node_modules/tesseract.js-core/tesseract-core-lstm.js',
      import.meta.url,
    ),
  },
  {
    asset: 'tesseract-core-lstm.wasm',
    source: new URL(
      '../../node_modules/tesseract.js-core/tesseract-core-lstm.wasm',
      import.meta.url,
    ),
  },
] as const

interface ManifestEntry {
  file: string
  size: number
  sha256: string
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function parseManifestSection(
  markdown: string,
  startMarker: string,
  endMarker: string,
): ManifestEntry[] {
  const start = markdown.indexOf(startMarker)
  const end = markdown.indexOf(endMarker, start + startMarker.length)
  if (start < 0 || end < 0) {
    throw new Error(`Bagian manifest tidak ditemukan: ${startMarker}`)
  }

  const section = markdown.slice(start + startMarker.length, end)
  const entries: ManifestEntry[] = []
  for (const line of section.split(/\r?\n/)) {
    const match = line.match(
      /^\|\s*`([^`]+)`\s*\|\s*(\d+)\s*\|\s*`([0-9a-f]{64})`\s*\|$/,
    )
    if (!match || !match[1] || !match[2] || !match[3]) continue
    entries.push({
      file: match[1],
      size: Number(match[2]),
      sha256: match[3],
    })
  }
  return entries
}

describe('aset OCR lokal Tugas 3.1', () => {
  it('berisi tepat 5 aset dan README.md tanpa file asing', () => {
    const actual = readdirSync(OCR_DIR).sort()
    expect(actual).toEqual(['README.md', ...ASSET_FILES].sort())
  })

  it('mencantumkan tepat 5 aset unik di manifest README.md', () => {
    const readme = new TextDecoder().decode(readFileSync(README_URL))
    const manifest = parseManifestSection(
      readme,
      '<!-- OCR_ASSET_MANIFEST_START -->',
      '<!-- OCR_ASSET_MANIFEST_END -->',
    )

    expect(manifest).toHaveLength(5)
    expect(manifest.map((entry) => entry.file).sort()).toEqual(
      [...ASSET_FILES].sort(),
    )
    expect(new Set(manifest.map((entry) => entry.file)).size).toBe(5)
  })

  it('ukuran dan SHA-256 setiap aset cocok dengan manifest README.md', () => {
    const readme = new TextDecoder().decode(readFileSync(README_URL))
    const manifest = parseManifestSection(
      readme,
      '<!-- OCR_ASSET_MANIFEST_START -->',
      '<!-- OCR_ASSET_MANIFEST_END -->',
    )

    for (const entry of manifest) {
      const bytes = readFileSync(new URL(entry.file, OCR_DIR))
      expect(bytes.length).toBe(entry.size)
      expect(sha256(bytes)).toBe(entry.sha256)
    }
  })

  it('worker dan core identik dengan file sumber di node_modules', () => {
    for (const { asset, source } of NODE_MODULE_SOURCES) {
      const destinationBytes = readFileSync(new URL(asset, OCR_DIR))
      const sourceBytes = readFileSync(source)
      expect(sha256(destinationBytes)).toBe(sha256(sourceBytes))
      expect(destinationBytes.length).toBe(sourceBytes.length)
    }
  })

  it('memiliki magic bytes WASM dan gzip yang benar', () => {
    const wasm = readFileSync(
      new URL('tesseract-core-lstm.wasm', OCR_DIR),
    )
    expect(Array.from(wasm.slice(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d])

    for (const lang of ['eng', 'ind'] as const) {
      const gzip = readFileSync(
        new URL(`${lang}.traineddata.gz`, OCR_DIR),
      )
      expect(Array.from(gzip.slice(0, 2))).toEqual([0x1f, 0x8b])
    }
  })

  it('hasil gunzip cocok dengan ukuran dan SHA-256 raw resmi', () => {
    const readme = new TextDecoder().decode(readFileSync(README_URL))
    const rawManifest = parseManifestSection(
      readme,
      '<!-- OCR_RAW_MANIFEST_START -->',
      '<!-- OCR_RAW_MANIFEST_END -->',
    )

    expect(rawManifest).toHaveLength(2)

    for (const lang of ['eng', 'ind'] as const) {
      const expected = rawManifest.find(
        (entry) => entry.file === `${lang}.traineddata`,
      )
      if (!expected) {
        throw new Error(`Raw manifest hilang untuk ${lang}`)
      }

      const gzip = readFileSync(
        new URL(`${lang}.traineddata.gz`, OCR_DIR),
      )
      const raw = gunzipSync(gzip)
      expect(raw.length).toBe(expected.size)
      expect(sha256(raw)).toBe(expected.sha256)
    }
  })
})
