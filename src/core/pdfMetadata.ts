import {
  buildMetadataComparison,
  createMetadataEntry,
  type MetadataComparison,
  type MetadataEntry,
} from './metadataSummary.ts'

export const MAX_PDF_BYTES = 15 * 1024 * 1024
export const PDF_MAGIC = '%PDF-'

export const PDF_METADATA_FIELDS = [
  'Title',
  'Author',
  'Subject',
  'Keywords',
  'Producer',
  'Creator',
  'CreationDate',
  'ModDate',
] as const

export type PdfMetadataErrorCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'INVALID_SIGNATURE'
  | 'READ_FAILED'
  | 'LOAD_FAILED'
  | 'ENCRYPTED_PDF'
  | 'CORRUPT_PDF'
  | 'STRIP_FAILED'
  | 'VERIFY_FAILED'

export class PdfMetadataError extends Error {
  readonly code: PdfMetadataErrorCode

  constructor(code: PdfMetadataErrorCode, message: string) {
    super(message)
    this.name = 'PdfMetadataError'
    this.code = code
  }
}

export interface PdfMetadataStripResult {
  blob: Blob
  before: MetadataEntry[]
  after: MetadataEntry[]
  comparison: MetadataComparison
}

type PdfLibModule = typeof import('@carboneio/pdf-lib')
type PdfDocumentInstance = Awaited<
  ReturnType<PdfLibModule['PDFDocument']['load']>
>

const MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const

export async function validatePdfBlob(blob: Blob): Promise<void> {
  if (blob.size <= 0) {
    throw new PdfMetadataError('EMPTY_FILE', 'File PDF kosong atau tidak dapat dibaca.')
  }
  if (blob.size > MAX_PDF_BYTES) {
    throw new PdfMetadataError(
      'FILE_TOO_LARGE',
      `Ukuran file PDF melebihi batas ${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB.`,
    )
  }

  let header: Uint8Array
  try {
    const buffer = await blob.slice(0, 5).arrayBuffer()
    header = new Uint8Array(buffer)
  } catch {
    throw new PdfMetadataError('READ_FAILED', 'Header PDF tidak dapat dibaca.')
  }

  if (header.length !== MAGIC_BYTES.length) {
    throw new PdfMetadataError(
      'INVALID_SIGNATURE',
      'File bukan PDF yang valid (tanda tangan %PDF- tidak ditemukan).',
    )
  }

  for (let index = 0; index < MAGIC_BYTES.length; index += 1) {
    if (header[index] !== MAGIC_BYTES[index]) {
      throw new PdfMetadataError(
        'INVALID_SIGNATURE',
        'File bukan PDF yang valid (tanda tangan %PDF- tidak ditemukan).',
      )
    }
  }
}

async function loadPdfLib(): Promise<PdfLibModule> {
  try {
    return await import('@carboneio/pdf-lib')
  } catch {
    throw new PdfMetadataError(
      'LOAD_FAILED',
      'Pustaka PDF lokal tidak dapat dimuat. Coba muat ulang halaman.',
    )
  }
}

async function loadPdfDocument(
  blob: Blob,
  lib: PdfLibModule,
): Promise<PdfDocumentInstance> {
  await validatePdfBlob(blob)

  let buffer: ArrayBuffer
  try {
    buffer = await blob.arrayBuffer()
  } catch {
    throw new PdfMetadataError('READ_FAILED', 'Isi file PDF tidak dapat dibaca.')
  }

  let doc: PdfDocumentInstance
  try {
    doc = await lib.PDFDocument.load(new Uint8Array(buffer), {
      updateMetadata: false,
      ignoreEncryption: true,
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'EncryptedPDFError') {
      throw new PdfMetadataError(
        'ENCRYPTED_PDF',
        'PDF terenkripsi tidak didukung untuk inspeksi atau pembersihan metadata.',
      )
    }
    throw new PdfMetadataError(
      'CORRUPT_PDF',
      'PDF rusak atau tidak dapat dibaca.',
    )
  }

  if (doc.isEncrypted) {
    throw new PdfMetadataError(
      'ENCRYPTED_PDF',
      'PDF terenkripsi tidak didukung untuk inspeksi atau pembersihan metadata.',
    )
  }

  if (!doc.catalog) {
    throw new PdfMetadataError(
      'CORRUPT_PDF',
      'PDF rusak atau tidak dapat dibaca.',
    )
  }

  return doc
}

function decodePdfValue(value: unknown, lib: PdfLibModule): string {
  try {
    if (
      value instanceof lib.PDFString ||
      value instanceof lib.PDFHexString
    ) {
      return value.decodeText()
    }
    if (value instanceof lib.PDFNumber) return String(value.asNumber())
    if (value instanceof lib.PDFBool) return String(value.asBoolean())
    if (value instanceof lib.PDFName) return value.decodeText()
    return String(value)
  } catch {
    return '[nilai PDF tidak dapat dibaca]'
  }
}

function collectPdfEntries(
  doc: PdfDocumentInstance,
  lib: PdfLibModule,
): MetadataEntry[] {
  const entries: MetadataEntry[] = []
  const note = doc.context.trailerInfo.Info
  const info = doc.context.lookupMaybe(note, lib.PDFDict)

  if (info) {
    const standardOrder = new Map<string, number>(
      PDF_METADATA_FIELDS.map((field, index) => [field.toLowerCase(), index]),
    )
    const infoFields: { name: string; value: string }[] = []

    for (const [nameObject, valueObject] of info.entries()) {
      let name: string
      try {
        name = nameObject.decodeText()
      } catch {
        name = 'key-tidak-dikenal'
      }
      infoFields.push({ name, value: decodePdfValue(valueObject, lib) })
    }

    infoFields.sort((left, right) => {
      const leftIndex = standardOrder.get(left.name.toLowerCase())
      const rightIndex = standardOrder.get(right.name.toLowerCase())
      if (leftIndex !== undefined && rightIndex !== undefined) {
        return leftIndex - rightIndex
      }
      if (leftIndex !== undefined) return -1
      if (rightIndex !== undefined) return 1
      return left.name.localeCompare(right.name)
    })

    for (const field of infoFields) {
      entries.push(
        createMetadataEntry('info', field.name, field.value, {
          sensitive: true,
        }),
      )
    }
  }

  const metadataObject = doc.catalog.get(lib.PDFName.of('Metadata'))
  if (metadataObject !== undefined) {
    entries.push(
      createMetadataEntry(
        'xmp',
        'Metadata',
        'Stream XMP /Metadata terdeteksi pada katalog PDF.',
        { label: 'Stream XMP', sensitive: true },
      ),
    )
  }

  return entries
}

export async function inspectPdfMetadata(blob: Blob): Promise<MetadataEntry[]> {
  const lib = await loadPdfLib()
  const doc = await loadPdfDocument(blob, lib)
  return collectPdfEntries(doc, lib)
}

export async function stripPdfMetadata(
  blob: Blob,
): Promise<PdfMetadataStripResult> {
  const lib = await loadPdfLib()
  const doc = await loadPdfDocument(blob, lib)
  const before = collectPdfEntries(doc, lib)

  const infoNote = doc.context.trailerInfo.Info
  const info = doc.context.lookupMaybe(infoNote, lib.PDFDict)
  if (info) {
    for (const key of info.keys()) {
      info.delete(key)
    }
  }
  if (infoNote instanceof lib.PDFRef) {
    doc.context.delete(infoNote)
  }
  delete doc.context.trailerInfo.Info

  const metadataObject = doc.catalog.get(lib.PDFName.of('Metadata'))
  if (metadataObject !== undefined) {
    doc.catalog.delete(lib.PDFName.of('Metadata'))
    if (metadataObject instanceof lib.PDFRef) {
      doc.context.delete(metadataObject)
    }
  }

  let bytes: Uint8Array
  try {
    bytes = await doc.save()
  } catch {
    throw new PdfMetadataError(
      'STRIP_FAILED',
      'Metadata PDF gagal dihapus. File mungkin rusak atau tidak didukung.',
    )
  }

  const copy = new Uint8Array(bytes)
  const cleanedBlob = new Blob([copy], { type: 'application/pdf' })

  let after: MetadataEntry[]
  try {
    after = await inspectPdfMetadata(cleanedBlob)
  } catch {
    throw new PdfMetadataError(
      'VERIFY_FAILED',
      'Hasil pembersihan PDF tidak dapat diverifikasi.',
    )
  }

  const comparison = buildMetadataComparison('pdf', before, after)
  if (!comparison.verified || after.length > 0) {
    throw new PdfMetadataError(
      'VERIFY_FAILED',
      'Verifikasi gagal: masih ada metadata PDF yang tersisa.',
    )
  }

  return {
    blob: cleanedBlob,
    before,
    after,
    comparison,
  }
}
