export type MetadataKind = 'image' | 'pdf'

export interface MetadataEntry {
  id: string
  block: string
  key: string
  label: string
  value: string
  sensitive: boolean
}

export interface MetadataComparison {
  kind: MetadataKind
  before: MetadataEntry[]
  after: MetadataEntry[]
  removed: MetadataEntry[]
  remainingSensitive: MetadataEntry[]
  beforeCount: number
  afterCount: number
  sensitiveRemovedCount: number
  verified: boolean
  summary: string
}

const MAX_METADATA_VALUE_LENGTH = 200

const BLOCK_LABELS = new Map<string, string>([
  ['ifd0', 'IFD0'],
  ['ifd1', 'IFD1'],
  ['exif', 'EXIF'],
  ['gps', 'GPS'],
  ['interop', 'Interop'],
  ['xmp', 'XMP'],
  ['iptc', 'IPTC'],
  ['jfif', 'JFIF'],
  ['ihdr', 'IHDR'],
  ['info', 'Info PDF'],
])

const FIELD_LABELS = new Map<string, string>([
  ['title', 'Judul'],
  ['author', 'Penulis'],
  ['subject', 'Subjek'],
  ['keywords', 'Kata Kunci'],
  ['producer', 'Produser'],
  ['creator', 'Pembuat'],
  ['creationdate', 'Tanggal Dibuat'],
  ['moddate', 'Tanggal Diubah'],
  ['make', 'Merek Kamera'],
  ['model', 'Model Kamera'],
  ['software', 'Perangkat Lunak'],
  ['artist', 'Artis'],
  ['copyright', 'Hak Cipta'],
  ['datetime', 'Waktu'],
  ['datetimeoriginal', 'Waktu Pengambilan'],
  ['datetimedigitized', 'Waktu Digitalisasi'],
  ['creatdate', 'Waktu Dibuat'],
  ['modifydate', 'Waktu Diubah'],
  ['gpslatitude', 'Latitude GPS'],
  ['gpslongitude', 'Longitude GPS'],
  ['gpslatituderef', 'Referensi Latitude'],
  ['gpslongituderef', 'Referensi Longitude'],
  ['gpsdatestamp', 'Tanggal GPS'],
  ['gpstimestamp', 'Waktu GPS'],
  ['latitude', 'Latitude'],
  ['longitude', 'Longitude'],
  ['lensmodel', 'Model Lensa'],
  ['lensmake', 'Merek Lensa'],
  ['owner', 'Pemilik'],
  ['ownername', 'Nama Pemilik'],
  ['serialnumber', 'Nomor Seri'],
  ['bodyserialnumber', 'Nomor Seri Kamera'],
  ['imageuniqueid', 'ID Unik Gambar'],
  ['usercomment', 'Komentar Pengguna'],
  ['xpauthor', 'Penulis (XP)'],
  ['xpcomment', 'Komentar (XP)'],
  ['xptitle', 'Judul (XP)'],
  ['imagedescription', 'Deskripsi Gambar'],
  ['hostcomputer', 'Komputer Host'],
  ['processingsoftware', 'Perangkat Lunak Pengolah'],
  ['metadata', 'Stream XMP'],
])

const TECHNICAL_KEYS = new Set<string>([
  'jfifversion',
  'xresolution',
  'yresolution',
  'resolutionunit',
  'imagewidth',
  'imageheight',
  'bitdepth',
  'colortype',
  'compression',
  'filter',
  'interlace',
  'orientation',
  'xresolution',
  'yresolution',
  'ycbcrpositioning',
  'exifversion',
  'componentsconfiguration',
  'flashpixversion',
  'colorspace',
  'exifimagewidth',
  'exifimageheight',
  'jfifthumbnailwidth',
  'jfifthumbnailheight',
])

const SENSITIVE_KEYS = new Set<string>([
  'latitude',
  'longitude',
  'gpslatitude',
  'gpslongitude',
  'gpslatituderef',
  'gpslongituderef',
  'gpsaltitude',
  'gpsdatestamp',
  'gpstimestamp',
  'gpspositioningerror',
  'gpsimgdirection',
  'gpsdestlatitude',
  'gpsdestlongitude',
  'make',
  'model',
  'lensmake',
  'lensmodel',
  'serialnumber',
  'bodyserialnumber',
  'ownername',
  'cameraownername',
  'software',
  'processingsoftware',
  'hostcomputer',
  'artist',
  'author',
  'copyright',
  'byline',
  'credit',
  'imagedescription',
  'imageuniqueid',
  'usercomment',
  'xpauthor',
  'xpcomment',
  'xptitle',
  'xpkeywords',
  'xpsubject',
  'creator',
  'title',
  'subject',
  'keywords',
  'description',
  'rights',
  'owner',
  'datetime',
  'datetimeoriginal',
  'datetimedigitized',
  'createdate',
  'creatdate',
  'modifydate',
  'metadata',
])

const SENSITIVE_PREFIXES = [
  'gps',
  'datetime',
  'offsettime',
  'subsectime',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isByteArray(value: unknown): value is Uint8Array | ArrayBuffer {
  return value instanceof Uint8Array || value instanceof ArrayBuffer
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  }
  if (isByteArray(value)) {
    return `[data biner ${value.byteLength} byte]`
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatScalar(item)).join(', ')
  }
  if (isRecord(value)) {
    try {
      return JSON.stringify(value)
    } catch {
      return '[objek metadata]'
    }
  }
  return String(value)
}

function stripUnsafeCharacters(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function formatMetadataValue(
  value: unknown,
  maxLength = MAX_METADATA_VALUE_LENGTH,
): string {
  const safeMax =
    Number.isFinite(maxLength) && maxLength > 0
      ? Math.floor(maxLength)
      : MAX_METADATA_VALUE_LENGTH
  let text: string
  try {
    text = formatScalar(value)
  } catch {
    text = '[nilai metadata tidak dapat dibaca]'
  }
  const clean = stripUnsafeCharacters(text)
  if (clean.length <= safeMax) return clean
  return `${clean.slice(0, Math.max(0, safeMax - 3))}...`
}

export function isSensitiveMetadataKey(key: string, block = ''): boolean {
  const normalized = stripUnsafeCharacters(key).toLowerCase()
  if (!normalized) return false

  if (TECHNICAL_KEYS.has(normalized)) return false

  if (SENSITIVE_KEYS.has(normalized)) return true
  if (SENSITIVE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true
  }

  const normalizedBlock = stripUnsafeCharacters(block).toLowerCase()
  if (normalizedBlock === 'jfif' || normalizedBlock === 'ihdr') {
    return false
  }

  if (normalizedBlock === 'info' || normalizedBlock === 'xmp') return true
  return true
}

export function getMetadataLabel(key: string): string {
  const normalized = stripUnsafeCharacters(key).toLowerCase()
  return FIELD_LABELS.get(normalized) ?? stripUnsafeCharacters(key)
}

export function getMetadataBlockLabel(block: string): string {
  const normalized = stripUnsafeCharacters(block).toLowerCase()
  return BLOCK_LABELS.get(normalized) ?? stripUnsafeCharacters(block)
}

export function createMetadataEntry(
  block: string,
  key: string,
  rawValue: unknown,
  options: {
    label?: string
    sensitive?: boolean
    id?: string
  } = {},
): MetadataEntry {
  const safeBlock = stripUnsafeCharacters(block) || 'metadata'
  const safeKey = stripUnsafeCharacters(key) || 'tanpa-nama'
  const id = options.id ?? `${safeBlock}:${safeKey}`
  return {
    id,
    block: safeBlock,
    key: safeKey,
    label: options.label ?? getMetadataLabel(safeKey),
    value: formatMetadataValue(rawValue),
    sensitive: options.sensitive ?? isSensitiveMetadataKey(safeKey, safeBlock),
  }
}

export function dedupeMetadataEntries(entries: MetadataEntry[]): MetadataEntry[] {
  const seen = new Set<string>()
  const result: MetadataEntry[] = []
  for (const entry of entries) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    result.push(entry)
  }
  return result
}

export function buildMetadataComparison(
  kind: MetadataKind,
  beforeEntries: MetadataEntry[],
  afterEntries: MetadataEntry[],
): MetadataComparison {
  const before = dedupeMetadataEntries(beforeEntries)
  const after = dedupeMetadataEntries(afterEntries)
  const afterIds = new Set(after.map((entry) => entry.id))
  const removed = before.filter((entry) => !afterIds.has(entry.id))
  const remainingSensitive = after.filter((entry) => entry.sensitive)
  const sensitiveRemovedCount = removed.filter((entry) => entry.sensitive).length
  const verified = remainingSensitive.length === 0

  const summary = verified
    ? `${sensitiveRemovedCount} metadata sensitif dihapus, 0 tersisa - terverifikasi bersih.`
    : `${sensitiveRemovedCount} metadata sensitif dihapus, ${remainingSensitive.length} masih tersisa.`

  return {
    kind,
    before,
    after,
    removed,
    remainingSensitive,
    beforeCount: before.length,
    afterCount: after.length,
    sensitiveRemovedCount,
    verified,
    summary,
  }
}

export function flattenMetadataRecord(
  raw: unknown,
  fallbackBlock = 'metadata',
): MetadataEntry[] {
  if (!isRecord(raw)) return []

  const entries: MetadataEntry[] = []
  const seen = new Set<string>()

  function add(block: string, key: string, value: unknown): void {
    const entry = createMetadataEntry(block, key, value)
    if (seen.has(entry.id)) return
    seen.add(entry.id)
    entries.push(entry)
  }

  for (const [topKey, topValue] of Object.entries(raw)) {
    if (topValue === null || topValue === undefined) continue
    if (isRecord(topValue)) {
      for (const [key, value] of Object.entries(topValue)) {
        if (value === null || value === undefined) continue
        add(topKey, key, value)
      }
    } else {
      add(fallbackBlock, topKey, topValue)
    }
  }

  return entries
}
