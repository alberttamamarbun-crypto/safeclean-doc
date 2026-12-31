export type ExportFilenameExtension = 'pdf' | 'jpg'

const MAX_FILENAME_BASE_LENGTH = 80
const WINDOWS_RESERVED_NAME =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

function padTwo(value: number): string {
  return String(value).padStart(2, '0')
}

function formatFallbackFilename(
  now: Date,
  extension: ExportFilenameExtension,
): string {
  const year = now.getFullYear()
  const month = padTwo(now.getMonth() + 1)
  const day = padTwo(now.getDate())
  const hour = padTwo(now.getHours())
  const minute = padTwo(now.getMinutes())
  return `dokumen-${year}${month}${day}-${hour}${minute}.${extension}`
}

function stripOutputExtension(
  value: string,
  extension: ExportFilenameExtension,
): string {
  if (extension === 'pdf') {
    return value.replace(/(?:\.pdf)+$/i, '')
  }
  return value.replace(/(?:\.jpe?g)+$/i, '')
}

export function sanitizeExportFilename(
  input: unknown,
  extension: ExportFilenameExtension,
  now = new Date(),
): string {
  const fallback = formatFallbackFilename(now, extension)
  if (typeof input !== 'string') return fallback

  let base = input.normalize('NFKC')
  base = base.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  base = base.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
  base = base.replace(/[\u200b-\u200d\ufeff]/g, '')
  base = base.replace(/[<>:"/\\|?*]/g, ' ')
  base = base.replace(/\.{2,}/g, '')
  base = base.replace(/\s+/g, ' ').trim()
  base = stripOutputExtension(base, extension).trim()
  base = base.replace(/^[.\s]+|[.\s]+$/g, '')
  base = base.replace(/-{2,}/g, '-')

  if (!base) return fallback

  const stem = base.split('.')[0]?.trim() ?? ''
  if (WINDOWS_RESERVED_NAME.test(stem) || WINDOWS_RESERVED_NAME.test(base)) {
    base = `dokumen-${base}`
  }

  base = base.slice(0, MAX_FILENAME_BASE_LENGTH)
  base = base.replace(/^[.\s]+|[.\s]+$/g, '')
  if (!base) return fallback

  return `${base}.${extension}`
}
