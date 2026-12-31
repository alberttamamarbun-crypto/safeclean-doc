import { describe, expect, it } from 'vitest'
import compressionSource from '../../src/core/compression.ts?raw'
import exportFilenameSource from '../../src/core/exportFilename.ts?raw'
import jpgExportSource from '../../src/core/jpgExport.ts?raw'
import pdfEncryptionSource from '../../src/core/pdfEncryption.ts?raw'
import pdfExportSource from '../../src/core/pdfExport.ts?raw'
import mainSource from '../../src/main.ts?raw'
import pageListSource from '../../src/ui/pageList.ts?raw'
import exportPanelSource from '../../src/ui/exportPanel.ts?raw'
import { validateExportPasswordPair } from '../../src/ui/exportPanel.ts'
import { validatePdfPassword } from '../../src/core/pdfEncryption.ts'

const FORBIDDEN_PATTERNS = [
  /innerHTML/,
  /outerHTML/,
  /insertAdjacentHTML/,
  /document\.write/,
  /setAttribute\s*\(\s*['"]style/,
  /crypto-js/,
]

describe('validasi pasangan password ekspor', () => {
  it('menerima password ASCII printable yang cocok', () => {
    expect(validateExportPasswordPair('Rahasia 123!', 'Rahasia 123!').ok).toBe(
      true,
    )
    expect(
      validateExportPasswordPair(' spasi ', ' spasi ').ok,
    ).toBe(true)
  })

  it('menolak password kosong, tidak cocok, non-ASCII, dan lebih dari 127', () => {
    expect(validateExportPasswordPair('', '').ok).toBe(false)
    expect(validateExportPasswordPair('Rahasia 123!', 'Rahasia 123').ok).toBe(
      false,
    )
    expect(validateExportPasswordPair('caf\u00e9', 'caf\u00e9').ok).toBe(false)
    expect(
      validateExportPasswordPair('a'.repeat(128), 'a'.repeat(128)).ok,
    ).toBe(false)
    expect(validateExportPasswordPair('a'.repeat(127), 'a'.repeat(127)).ok).toBe(
      true,
    )
  })

  it('tidak mencantumkan password pada pesan kesalahan validasi', () => {
    const secret = 'Rahasia-Unik-123'
    const result = validateExportPasswordPair(secret, `${secret}-beda`)
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain(secret)
  })
})

describe('audit panel ekspor dan integrasi UI', () => {
  it('tidak memakai API HTML berbahaya atau crypto-js di modul ekspor', () => {
    for (const source of [
      exportPanelSource,
      mainSource,
      pageListSource,
      pdfExportSource,
      pdfEncryptionSource,
      jpgExportSource,
      compressionSource,
      exportFilenameSource,
    ]) {
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(source).not.toMatch(pattern)
      }
    }
  })

  it('memakai input password yang aman dan tidak menyimpan password', () => {
    expect(exportPanelSource).toContain("passwordInput.type = 'password'")
    expect(exportPanelSource).toContain(
      "confirmInput.type = 'password'",
    )
    expect(exportPanelSource).toContain(
      "passwordInput.autocomplete = 'new-password'",
    )
    expect(exportPanelSource).toContain(
      "confirmInput.autocomplete = 'new-password'",
    )
    expect(exportPanelSource).toContain(
      'passwordInput.spellcheck = false',
    )
    expect(exportPanelSource).toContain(
      'confirmInput.spellcheck = false',
    )
    expect(exportPanelSource).toContain('passwordInput.maxLength = 127')
    expect(exportPanelSource).toContain('confirmInput.maxLength = 127')
    expect(exportPanelSource).not.toMatch(
      /localStorage|sessionStorage|indexedDB|IndexedDB|console\./,
    )
  })

  it('mengosongkan nilai password saat selesai, batal, JPG, reset, dan pagehide', () => {
    expect(exportPanelSource).toContain("passwordInput.value = ''")
    expect(exportPanelSource).toContain("confirmInput.value = ''")
    expect(exportPanelSource).toContain(
      'if (!isPdf) encryptionToggle.checked = false',
    )
    expect(exportPanelSource).toMatch(
      /formatOptions\.addEventListener\([\s\S]*?clearPasswords\(\)/,
    )
    expect(mainSource).toContain('request.password = undefined')
    expect(mainSource).toContain('exportPanel.clearPasswords()')
    expect(mainSource).toContain('exportPanel.reset()')
    expect(mainSource).toContain("'pagehide'")
    expect(validatePdfPassword('Rahasia 123!').ok).toBe(true)
  })

  it('menjaga tombol Batal tetap aktif dan memeriksa sinyal abort', () => {
    expect(exportPanelSource).toContain(
      "closeButton.textContent = busy ? 'Batal' : 'Tutup'",
    )
    expect(exportPanelSource).not.toMatch(/closeButton\.disabled/)
    expect(mainSource).toContain('controller.signal.aborted')
    expect(mainSource).toContain('exportAbort?.abort()')
    expect(mainSource).toContain('exportPageToJpg')
    expect(mainSource).toContain('exportSessionToPdf')
    expect(mainSource).toContain('handleExportCancel')
  })

  it('memastikan preset dan unit target konsisten di UI', () => {
    expect(compressionSource).toContain("'200KB': 200_000")
    expect(compressionSource).toContain("'500KB': 500_000")
    expect(compressionSource).toContain("'1MB': 1_000_000")
    expect(exportPanelSource).toContain('EXPORT_PRESET_LABELS[preset]')
    expect(exportPanelSource).toContain("'original'")
  })
})
