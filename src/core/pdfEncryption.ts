import { MAX_EXPORT_PDF_BYTES } from './exportLimits.ts'

export const MAX_PDF_PASSWORD_BYTES = 127
export const MIN_PRINTABLE_ASCII = 0x20
export const MAX_PRINTABLE_ASCII = 0x7e

type PdfLibModule = typeof import('@carboneio/pdf-lib')

export type PdfEncryptionErrorCode =
  | 'CANCELLED'
  | 'INVALID_PASSWORD'
  | 'LOAD_FAILED'
  | 'ENCRYPT_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'VERIFY_FAILED'

export class PdfEncryptionError extends Error {
  readonly code: PdfEncryptionErrorCode

  constructor(code: PdfEncryptionErrorCode, message: string) {
    super(message)
    this.name = 'PdfEncryptionError'
    this.code = code
  }
}

export interface PdfPasswordValidation {
  ok: boolean
  message?: string
}

export interface EncryptPdfOptions {
  signal?: AbortSignal
  expectedPageCount?: number
}

export interface VerifyEncryptedPdfOptions {
  signal?: AbortSignal
  expectedPageCount?: number
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new PdfEncryptionError('CANCELLED', 'Ekspor dibatalkan.')
  }
}

async function loadPdfLib(): Promise<PdfLibModule> {
  try {
    return await import('@carboneio/pdf-lib')
  } catch {
    throw new PdfEncryptionError(
      'LOAD_FAILED',
      'Pustaka PDF lokal tidak dapat dimuat. Coba muat ulang halaman.',
    )
  }
}

export function validatePdfPassword(password: unknown): PdfPasswordValidation {
  if (typeof password !== 'string') {
    return { ok: false, message: 'Password PDF harus berupa teks.' }
  }
  if (password.length === 0) {
    return { ok: false, message: 'Password PDF tidak boleh kosong.' }
  }
  if (password.length > MAX_PDF_PASSWORD_BYTES) {
    return {
      ok: false,
      message: `Password PDF maksimal ${MAX_PDF_PASSWORD_BYTES} byte ASCII.`,
    }
  }
  for (let index = 0; index < password.length; index += 1) {
    const code = password.charCodeAt(index)
    if (code < MIN_PRINTABLE_ASCII || code > MAX_PRINTABLE_ASCII) {
      return {
        ok: false,
        message:
          'Password PDF hanya boleh berisi karakter ASCII printable (0x20–0x7E).',
      }
    }
  }
  return { ok: true }
}

export function isValidPdfPassword(password: unknown): password is string {
  return validatePdfPassword(password).ok
}

export function assertValidPdfPassword(
  password: unknown,
): asserts password is string {
  const validation = validatePdfPassword(password)
  if (!validation.ok) {
    throw new PdfEncryptionError(
      'INVALID_PASSWORD',
      validation.message ?? 'Password PDF tidak valid.',
    )
  }
}

function assertPdfMetadataEmpty(
  doc: Awaited<ReturnType<PdfLibModule['PDFDocument']['load']>>,
  lib: PdfLibModule,
): void {
  const fields: Array<[string, unknown]> = [
    ['Title', doc.getTitle()],
    ['Author', doc.getAuthor()],
    ['Subject', doc.getSubject()],
    ['Keywords', doc.getKeywords()],
    ['Producer', doc.getProducer()],
    ['Creator', doc.getCreator()],
    ['CreationDate', doc.getCreationDate()],
    ['ModDate', doc.getModificationDate()],
  ]
  for (const [field, value] of fields) {
    if (value !== undefined) {
      throw new PdfEncryptionError(
        'VERIFY_FAILED',
        `Verifikasi metadata gagal: ${field} masih tersisa setelah dekripsi.`,
      )
    }
  }
  if (doc.catalog.get(lib.PDFName.of('Metadata')) !== undefined) {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi metadata gagal: stream XMP masih tersisa setelah dekripsi.',
    )
  }
  const infoNote = doc.context.trailerInfo.Info
  const info = doc.context.lookupMaybe(infoNote, lib.PDFDict)
  if (info && info.keys().length > 0) {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi metadata gagal: dictionary Info masih berisi data.',
    )
  }
}

function assertAes256Dictionary(
  rawDoc: Awaited<ReturnType<PdfLibModule['PDFDocument']['load']>>,
  lib: PdfLibModule,
): void {
  const encryptRef = rawDoc.context.trailerInfo.Encrypt
  if (!encryptRef) {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: dictionary /Encrypt tidak ditemukan.',
    )
  }

  try {
    const encrypt = rawDoc.context.lookup(encryptRef, lib.PDFDict)
    const version = encrypt.lookup(lib.PDFName.of('V'), lib.PDFNumber)
    const revision = encrypt.lookup(lib.PDFName.of('R'), lib.PDFNumber)
    const length = encrypt.lookup(lib.PDFName.of('Length'), lib.PDFNumber)
    const cryptFilters = encrypt.lookup(lib.PDFName.of('CF'), lib.PDFDict)
    const standardFilter = cryptFilters.lookup(
      lib.PDFName.of('StdCF'),
      lib.PDFDict,
    )
    const method = standardFilter
      .lookup(lib.PDFName.of('CFM'), lib.PDFName)
      .decodeText()

    if (
      version.asNumber() !== 5 ||
      revision.asNumber() !== 6 ||
      length.asNumber() !== 256 ||
      method !== 'AESV3'
    ) {
      throw new PdfEncryptionError(
        'VERIFY_FAILED',
        'Verifikasi enkripsi gagal: parameter bukan AES-256 V5/R6/AESV3.',
      )
    }
  } catch (error) {
    if (error instanceof PdfEncryptionError) throw error
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: dictionary keamanan PDF tidak dapat dibaca.',
    )
  }
}

export async function verifyEncryptedPdf(
  blob: Blob,
  password: string,
  options: VerifyEncryptedPdfOptions = {},
): Promise<void> {
  assertValidPdfPassword(password)
  throwIfAborted(options.signal)
  if (!(blob instanceof Blob) || blob.size <= 0) {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: file PDF tidak valid.',
    )
  }
  if (blob.size > MAX_EXPORT_PDF_BYTES) {
    throw new PdfEncryptionError(
      'OUTPUT_TOO_LARGE',
      'Ukuran PDF hasil enkripsi melebihi batas aman ekspor.',
    )
  }

  const lib = await loadPdfLib()
  throwIfAborted(options.signal)

  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await blob.arrayBuffer())
  } catch {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: isi PDF tidak dapat dibaca.',
    )
  }

  let rawDoc: Awaited<ReturnType<PdfLibModule['PDFDocument']['load']>>
  try {
    rawDoc = await lib.PDFDocument.load(bytes, {
      updateMetadata: false,
      ignoreEncryption: true,
    })
  } catch {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: PDF tidak dapat dibaca tanpa password.',
    )
  }

  if (!rawDoc.isEncrypted) {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: PDF tidak terdeteksi terenkripsi.',
    )
  }
  assertAes256Dictionary(rawDoc, lib)
  throwIfAborted(options.signal)

  const wrongPassword = password === '!' ? '?' : '!'
  let wrongPasswordAccepted = false
  try {
    await lib.PDFDocument.load(bytes, {
      updateMetadata: false,
      password: wrongPassword,
    })
    wrongPasswordAccepted = true
  } catch {
    wrongPasswordAccepted = false
  }
  if (wrongPasswordAccepted) {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: password salah tidak ditolak.',
    )
  }
  throwIfAborted(options.signal)

  let decrypted: Awaited<ReturnType<PdfLibModule['PDFDocument']['load']>>
  try {
    decrypted = await lib.PDFDocument.load(bytes, {
      updateMetadata: false,
      password,
    })
  } catch {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: PDF tidak dapat dibuka dengan password yang benar.',
    )
  }

  if (
    options.expectedPageCount !== undefined &&
    decrypted.getPageCount() !== options.expectedPageCount
  ) {
    throw new PdfEncryptionError(
      'VERIFY_FAILED',
      'Verifikasi enkripsi gagal: jumlah halaman berubah setelah dekripsi.',
    )
  }
  assertPdfMetadataEmpty(decrypted, lib)
  throwIfAborted(options.signal)
}

export async function encryptPdfBlob(
  cleanedBlob: Blob,
  password: string,
  options: EncryptPdfOptions = {},
): Promise<Blob> {
  assertValidPdfPassword(password)
  throwIfAborted(options.signal)
  if (!(cleanedBlob instanceof Blob) || cleanedBlob.size <= 0) {
    throw new PdfEncryptionError(
      'LOAD_FAILED',
      'PDF yang akan dienkripsi tidak valid.',
    )
  }
  if (cleanedBlob.size > MAX_EXPORT_PDF_BYTES) {
    throw new PdfEncryptionError(
      'OUTPUT_TOO_LARGE',
      'Ukuran PDF melebihi batas aman ekspor.',
    )
  }

  const lib = await loadPdfLib()
  throwIfAborted(options.signal)

  let inputBytes: Uint8Array
  try {
    inputBytes = new Uint8Array(await cleanedBlob.arrayBuffer())
  } catch {
    throw new PdfEncryptionError(
      'LOAD_FAILED',
      'Isi PDF tidak dapat dibaca untuk dienkripsi.',
    )
  }

  let doc: Awaited<ReturnType<PdfLibModule['PDFDocument']['load']>>
  try {
    doc = await lib.PDFDocument.load(inputBytes, {
      updateMetadata: false,
      ignoreEncryption: false,
    })
  } catch {
    throw new PdfEncryptionError(
      'LOAD_FAILED',
      'PDF tidak dapat dimuat untuk dienkripsi.',
    )
  }
  if (doc.isEncrypted) {
    throw new PdfEncryptionError(
      'ENCRYPT_FAILED',
      'PDF sudah terenkripsi dan tidak dapat dienkripsi ulang.',
    )
  }

  const expectedPageCount = options.expectedPageCount ?? doc.getPageCount()
  throwIfAborted(options.signal)

  let savedBytes: Uint8Array
  try {
    doc.encrypt({
      userPassword: password,
      ownerPassword: password,
      algorithm: 'AES-256',
    })
    savedBytes = await doc.save()
  } catch {
    throw new PdfEncryptionError(
      'ENCRYPT_FAILED',
      'PDF gagal dienkripsi. Coba lagi.',
    )
  }

  const encryptedBlob = new Blob([new Uint8Array(savedBytes)], {
    type: 'application/pdf',
  })
  if (encryptedBlob.size > MAX_EXPORT_PDF_BYTES) {
    throw new PdfEncryptionError(
      'OUTPUT_TOO_LARGE',
      'Ukuran PDF hasil enkripsi melebihi batas aman ekspor.',
    )
  }

  await verifyEncryptedPdf(encryptedBlob, password, {
    signal: options.signal,
    expectedPageCount,
  })
  return encryptedBlob
}
