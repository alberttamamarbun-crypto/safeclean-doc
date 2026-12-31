import { describe, expect, it } from 'vitest'
import {
  MAX_PDF_BYTES,
  PDF_METADATA_FIELDS,
  PdfMetadataError,
  inspectPdfMetadata,
  stripPdfMetadata,
  validatePdfBlob,
} from '../../src/core/pdfMetadata.ts'

function blobFrom(bytes: Uint8Array, type = 'application/pdf'): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return new Blob([buffer], { type })
}

async function createPdfWithMetadata(encrypt = false): Promise<Blob> {
  const lib = await import('@carboneio/pdf-lib')
  const doc = await lib.PDFDocument.create()
  doc.addPage([200, 200])
  doc.setTitle('Laporan Rahasia')
  doc.setAuthor('Budi <script>alert(1)</script>')
  doc.setSubject('Subjek Rahasia')
  doc.setKeywords(['rahasia', 'gaji'])
  doc.setProducer('Mesin Uji Lokal')
  doc.setCreator('Aplikasi Uji')
  doc.setCreationDate(new Date('2024-05-06T07:08:09.000Z'))
  doc.setModificationDate(new Date('2024-05-07T08:09:10.000Z'))

  const info = doc.context.lookup(doc.context.trailerInfo.Info, lib.PDFDict)
  info.set(lib.PDFName.of('CustomSecret'), lib.PDFString.of('nilai-kustom'))
  const xmpStream = doc.context.flateStream(
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><x:CreatorTool>Uji</x:CreatorTool></x:xmpmeta>',
    { Type: 'Metadata', Subtype: 'XML' },
  )
  const xmpRef = doc.context.register(xmpStream)
  doc.catalog.set(lib.PDFName.of('Metadata'), xmpRef)

  if (encrypt) {
    doc.encrypt({
      userPassword: 'pengguna-rahasia',
      ownerPassword: 'pemilik-rahasia',
    })
  }

  return blobFrom(await doc.save())
}

describe('pdfMetadata', () => {
  it('memvalidasi magic bytes dan ukuran PDF', async () => {
    await expect(validatePdfBlob(new Blob([]))).rejects.toMatchObject({
      name: 'PdfMetadataError',
      code: 'EMPTY_FILE',
    })
    await expect(
      validatePdfBlob(blobFrom(new TextEncoder().encode('%PDX-1.7'))),
    ).rejects.toMatchObject({
      code: 'INVALID_SIGNATURE',
    })
    await expect(
      validatePdfBlob(new Blob([new Uint8Array(MAX_PDF_BYTES + 1)])),
    ).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE',
    })
    await expect(
      validatePdfBlob(blobFrom(new TextEncoder().encode('%PDF-1.7'))),
    ).resolves.toBeUndefined()
  })

  it('membaca 8 field Info standar, key kustom, dan stream XMP', async () => {
    const blob = await createPdfWithMetadata()
    const entries = await inspectPdfMetadata(blob)
    const keys = entries.map((entry) => entry.key)

    for (const field of PDF_METADATA_FIELDS) {
      expect(keys).toContain(field)
    }
    expect(keys).toContain('CustomSecret')
    expect(
      entries.find((entry) => entry.key === 'CustomSecret')?.value,
    ).toBe('nilai-kustom')
    expect(entries.find((entry) => entry.key === 'Metadata')).toMatchObject({
      block: 'xmp',
      label: 'Stream XMP',
      sensitive: true,
    })
    expect(entries.every((entry) => entry.sensitive)).toBe(true)
    expect(
      entries.find((entry) => entry.key === 'Author')?.value,
    ).toContain('<script>alert(1)</script>')
  })

  it('menghapus seluruh metadata Info dan XMP lalu memverifikasi hasil', async () => {
    const source = await createPdfWithMetadata()
    const before = await inspectPdfMetadata(source)
    expect(before.length).toBeGreaterThanOrEqual(10)

    const result = await stripPdfMetadata(source)
    expect(result.before.length).toBe(before.length)
    expect(result.after).toEqual([])
    expect(result.comparison.afterCount).toBe(0)
    expect(result.comparison.remainingSensitive).toHaveLength(0)
    expect(result.comparison.verified).toBe(true)
    expect(result.comparison.sensitiveRemovedCount).toBe(before.length)
    expect(result.blob.type).toBe('application/pdf')
    expect(await inspectPdfMetadata(result.blob)).toEqual([])
  })

  it('menolak PDF rusak dan PDF terenkripsi dengan kode aman', async () => {
    const corrupt = blobFrom(
      new TextEncoder().encode('%PDF-1.7\nini bukan dokumen pdf yang valid'),
    )
    await expect(inspectPdfMetadata(corrupt)).rejects.toBeInstanceOf(
      PdfMetadataError,
    )
    await expect(inspectPdfMetadata(corrupt)).rejects.toMatchObject({
      code: 'CORRUPT_PDF',
    })

    const encrypted = await createPdfWithMetadata(true)
    await expect(inspectPdfMetadata(encrypted)).rejects.toMatchObject({
      code: 'ENCRYPTED_PDF',
    })
    await expect(stripPdfMetadata(encrypted)).rejects.toMatchObject({
      code: 'ENCRYPTED_PDF',
    })
  })
})
