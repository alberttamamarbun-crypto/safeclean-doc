import { describe, expect, it } from 'vitest'
import metadataPanelSource from '../../src/ui/metadataPanel.ts?raw'
import imageMetadataSource from '../../src/core/imageMetadata.ts?raw'
import pdfMetadataSource from '../../src/core/pdfMetadata.ts?raw'
import metadataSummarySource from '../../src/core/metadataSummary.ts?raw'
import mainSource from '../../src/main.ts?raw'

const FORBIDDEN_PATTERNS = [
  /innerHTML/,
  /outerHTML/,
  /insertAdjacentHTML/,
  /document\.write/,
  /setAttribute\s*\(\s*['"]style/,
]

describe('metadataPanel keamanan DOM', () => {
  it('tidak memakai API HTML berbahaya di modul metadata dan main', () => {
    for (const source of [
      metadataPanelSource,
      imageMetadataSource,
      pdfMetadataSource,
      metadataSummarySource,
      mainSource,
    ]) {
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(source).not.toMatch(pattern)
      }
    }
  })

  it('memakai textContent untuk menampilkan metadata pengguna', () => {
    expect(metadataPanelSource).toContain('textContent')
    expect(metadataPanelSource).toContain('MAX_RENDERED_METADATA_ENTRIES')
  })
})
