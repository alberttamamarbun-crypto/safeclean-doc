import { describe, expect, it } from 'vitest'
import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
} from '@carboneio/pdf-lib'
import {
  PdfEncryptionError,
  encryptPdfBlob,
  isValidPdfPassword,
  validatePdfPassword,
  verifyEncryptedPdf,
} from '../../src/core/pdfEncryption.ts'
import pdfEncryptionSource from '../../src/core/pdfEncryption.ts?raw'
import {
  buildPdfFromPages,
  exportSessionToPdf,
} from '../../src/core/pdfExport.ts'
import type { ScannedPage } from '../../src/core/session.ts'

const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function base64ToBytes(value: string): ArrayBuffer {
  const decoded = atob(value)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index)
  }
  return bytes.buffer
}

async function makeCleanPdfBlob(): Promise<Blob> {
  const page: ScannedPage = {
    id: 'page-1',
    sourceType: 'image',
    originalMeta: { name: 'dokumen.png' },
    blob: new Blob([base64ToBytes(PNG_1X1_BASE64)], { type: 'image/png' }),
    width: 1,
    height: 1,
    rotation: 0,
    filter: 'original',
    redactions: [],
  }
  return buildPdfFromPages([page])
}

describe('validasi password PDF', () => {
  it('menerima ASCII printable non-kosong maksimal 127 byte', () => {
    expect(validatePdfPassword('Rahasia 123!').ok).toBe(true)
    expect(validatePdfPassword(' spasi ').ok).toBe(true)
    expect(validatePdfPassword('a'.repeat(127)).ok).toBe(true)
    expect(isValidPdfPassword('a'.repeat(127))).toBe(true)
  })

  it('menolak password kosong, non-ASCII, kontrol, dan lebih dari 127 byte', () => {
    for (const invalid of [
      '',
      'a'.repeat(128),
      'caf\u00e9',
      'baris\nbaru',
      'tab\t',
      'x\u0000y',
      undefined,
      123,
    ]) {
      const result = validatePdfPassword(invalid)
      expect(result.ok).toBe(false)
      expect(result.message).toBeTruthy()
      if (String(invalid).length > 0) {
        expect(result.message).not.toContain(String(invalid))
      }
    }
  })
})

describe('enkripsi PDF AES-256 nyata', () => {
  it('menghasilkan AES-256 V5/R6/AESV3 dan menolak tanpa atau password salah', async () => {
    const clean = await makeCleanPdfBlob()
    const password = 'Rahasia 123!'
    const encrypted = await encryptPdfBlob(clean, password)
    const bytes = new Uint8Array(await encrypted.arrayBuffer())

    expect(encrypted.type).toBe('application/pdf')
    expect(String.fromCharCode(...bytes.slice(0, 5))).toBe('%PDF-')

    await expect(
      PDFDocument.load(bytes, { updateMetadata: false }),
    ).rejects.toThrow()
    await expect(
      PDFDocument.load(bytes, {
        updateMetadata: false,
        password: 'PasswordSalah!',
      }),
    ).rejects.toThrow()

    const raw = await PDFDocument.load(bytes, {
      updateMetadata: false,
      ignoreEncryption: true,
    })
    expect(raw.isEncrypted).toBe(true)
    const encryptRef = raw.context.trailerInfo.Encrypt
    expect(encryptRef).toBeDefined()
    if (!encryptRef) throw new Error('Encrypt dictionary tidak ditemukan')
    const encrypt = raw.context.lookup(encryptRef, PDFDict)
    expect(
      encrypt.lookup(PDFName.of('V'), PDFNumber).asNumber(),
    ).toBe(5)
    expect(
      encrypt.lookup(PDFName.of('R'), PDFNumber).asNumber(),
    ).toBe(6)
    expect(
      encrypt.lookup(PDFName.of('Length'), PDFNumber).asNumber(),
    ).toBe(256)
    expect(
      encrypt.lookup(PDFName.of('Filter'), PDFName).decodeText(),
    ).toBe('Standard')
    const cryptFilters = encrypt.lookup(PDFName.of('CF'), PDFDict)
    const standardFilter = cryptFilters.lookup(
      PDFName.of('StdCF'),
      PDFDict,
    )
    expect(
      standardFilter.lookup(PDFName.of('CFM'), PDFName).decodeText(),
    ).toBe('AESV3')
    expect(encrypt.get(PDFName.of('O'))).toBeDefined()
    expect(encrypt.get(PDFName.of('OE'))).toBeDefined()
    expect(encrypt.get(PDFName.of('U'))).toBeDefined()
    expect(encrypt.get(PDFName.of('UE'))).toBeDefined()
  })

  it('membuka dengan password benar, halaman sama, metadata dan XMP kosong', async () => {
    const clean = await makeCleanPdfBlob()
    const password = 'Rahasia 123!'
    const encrypted = await encryptPdfBlob(clean, password, {
      expectedPageCount: 1,
    })
    const bytes = new Uint8Array(await encrypted.arrayBuffer())

    const decrypted = await PDFDocument.load(bytes, {
      updateMetadata: false,
      password,
    })
    expect(decrypted.isEncrypted).toBe(false)
    expect(decrypted.getPageCount()).toBe(1)
    expect(decrypted.getTitle()).toBeUndefined()
    expect(decrypted.getAuthor()).toBeUndefined()
    expect(decrypted.getSubject()).toBeUndefined()
    expect(decrypted.getKeywords()).toBeUndefined()
    expect(decrypted.getProducer()).toBeUndefined()
    expect(decrypted.getCreator()).toBeUndefined()
    expect(decrypted.getCreationDate()).toBeUndefined()
    expect(decrypted.getModificationDate()).toBeUndefined()
    expect(decrypted.catalog.get(PDFName.of('Metadata'))).toBeUndefined()
    expect(decrypted.context.trailerInfo.Encrypt).toBeUndefined()

    await expect(
      verifyEncryptedPdf(encrypted, password, { expectedPageCount: 1 }),
    ).resolves.toBeUndefined()
    await expect(
      verifyEncryptedPdf(encrypted, 'PasswordSalah!'),
    ).rejects.toMatchObject({ code: 'VERIFY_FAILED' })
  })

  it('tidak pernah memakai ownerPassword kosong dan selalu meminta AES-256', () => {
    expect(pdfEncryptionSource).toMatch(/ownerPassword:\s*password/)
    expect(pdfEncryptionSource).not.toMatch(/ownerPassword:\s*['"`]{2}/)
    expect(pdfEncryptionSource).toContain("algorithm: 'AES-256'")
    expect(pdfEncryptionSource).not.toContain('allowWeakCryptography')
  })

  it('menolak PDF dengan metadata tersisa sebelum enkripsi diverifikasi', async () => {
    const dirtyDoc = await PDFDocument.create()
    dirtyDoc.addPage()
    dirtyDoc.setTitle('Judul Rahasia')
    const dirtyBytes = await dirtyDoc.save()
    const dirtyBlob = new Blob([new Uint8Array(dirtyBytes)], {
      type: 'application/pdf',
    })

    await expect(
      encryptPdfBlob(dirtyBlob, 'Rahasia 123!'),
    ).rejects.toMatchObject({ code: 'VERIFY_FAILED' })
  })

  it('mengenkripsi lewat exportSessionToPdf dan menolak password tidak valid', async () => {
    const page: ScannedPage = {
      id: 'page-1',
      sourceType: 'image',
      originalMeta: { name: 'dokumen.png' },
      blob: new Blob([base64ToBytes(PNG_1X1_BASE64)], { type: 'image/png' }),
      width: 1,
      height: 1,
      rotation: 0,
      filter: 'original',
      redactions: [],
    }
    const password = 'Rahasia 123!'
    const result = await exportSessionToPdf([page], {
      preset: 'original',
      password,
    })
    expect(result.encrypted).toBe(true)
    expect(result.targetMet).toBe(true)
    expect(result.pageCount).toBe(1)

    const bytes = new Uint8Array(await result.blob.arrayBuffer())
    await expect(
      PDFDocument.load(bytes, { updateMetadata: false }),
    ).rejects.toThrow()
    const decrypted = await PDFDocument.load(bytes, {
      updateMetadata: false,
      password,
    })
    expect(decrypted.getPageCount()).toBe(1)
    expect(decrypted.getTitle()).toBeUndefined()
    expect(decrypted.catalog.get(PDFName.of('Metadata'))).toBeUndefined()

    await expect(
      exportSessionToPdf([page], { password: 'caf\u00e9' }),
    ).rejects.toMatchObject({ code: 'INVALID_PASSWORD' })
  })

  it('menolak password tidak valid tanpa membocorkan nilainya di pesan error', async () => {
    const clean = await makeCleanPdfBlob()
    const secret = 'rahasia\u00e9'

    try {
      await encryptPdfBlob(clean, secret)
      throw new Error('seharusnya gagal')
    } catch (error) {
      expect(error).toBeInstanceOf(PdfEncryptionError)
      expect((error as PdfEncryptionError).code).toBe('INVALID_PASSWORD')
      expect((error as Error).message).not.toContain(secret)
    }

    await expect(
      encryptPdfBlob(clean, 'a'.repeat(128)),
    ).rejects.toMatchObject({ code: 'INVALID_PASSWORD' })
  })
})
