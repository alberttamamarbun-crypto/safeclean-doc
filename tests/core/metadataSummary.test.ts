import { describe, expect, it } from 'vitest'
import {
  buildMetadataComparison,
  createMetadataEntry,
  dedupeMetadataEntries,
  flattenMetadataRecord,
  formatMetadataValue,
  getMetadataBlockLabel,
  getMetadataLabel,
  isSensitiveMetadataKey,
  type MetadataEntry,
} from '../../src/core/metadataSummary.ts'

describe('metadataSummary', () => {
  it('membersihkan karakter kontrol dan BiDi tetapi mempertahankan teks literal', () => {
    const raw = '  <script>alert(1)</script>\u0000\u0007\u202E  nama\tfile \u2066x\u2069  '
    expect(formatMetadataValue(raw)).toBe(
      '<script>alert(1)</script> nama file x',
    )
  })

  it('membatasi panjang nilai metadata', () => {
    const long = 'a'.repeat(500)
    const formatted = formatMetadataValue(long)
    expect(formatted).toHaveLength(200)
    expect(formatted.endsWith('...')).toBe(true)
    expect(formatMetadataValue(long, 10)).toBe('aaaaaaa...')
    expect(formatMetadataValue(long, 0)).toHaveLength(200)
    expect(formatMetadataValue(long, Number.NaN)).toHaveLength(200)
  })

  it('memformat nilai tanggal, angka, biner, dan array', () => {
    expect(formatMetadataValue(new Date('2024-05-06T07:08:09.000Z'))).toBe(
      '2024-05-06T07:08:09.000Z',
    )
    expect(formatMetadataValue(640)).toBe('640')
    expect(formatMetadataValue(new Uint8Array([1, 2, 3]))).toBe(
      '[data biner 3 byte]',
    )
    expect(formatMetadataValue(['a', 2, null])).toBe('a, 2,')
    expect(formatMetadataValue(null)).toBe('')
    expect(formatMetadataValue(undefined)).toBe('')
  })

  it('mengklasifikasikan key teknis dan sensitif', () => {
    expect(isSensitiveMetadataKey('Make', 'ifd0')).toBe(true)
    expect(isSensitiveMetadataKey('Model', 'ifd0')).toBe(true)
    expect(isSensitiveMetadataKey('DateTimeOriginal', 'exif')).toBe(true)
    expect(isSensitiveMetadataKey('Software', 'ifd0')).toBe(true)
    expect(isSensitiveMetadataKey('Artist', 'ifd0')).toBe(true)
    expect(isSensitiveMetadataKey('GPSLatitude', 'gps')).toBe(true)
    expect(isSensitiveMetadataKey('gpslongitude', 'gps')).toBe(true)
    expect(isSensitiveMetadataKey('Title', 'info')).toBe(true)

    expect(isSensitiveMetadataKey('JFIFVersion', 'jfif')).toBe(false)
    expect(isSensitiveMetadataKey('XResolution', 'ifd0')).toBe(false)
    expect(isSensitiveMetadataKey('ResolutionUnit', 'ifd0')).toBe(false)
    expect(isSensitiveMetadataKey('ImageWidth', 'ifd0')).toBe(false)
    expect(isSensitiveMetadataKey('ColorType', 'ihdr')).toBe(false)
    expect(isSensitiveMetadataKey('UnknownTag', 'jfif')).toBe(false)
    expect(isSensitiveMetadataKey('UnknownTag', 'ihdr')).toBe(false)
  })

  it('memberi label ramah untuk key dan blok yang dikenal', () => {
    expect(getMetadataLabel('DateTimeOriginal')).toBe('Waktu Pengambilan')
    expect(getMetadataLabel('CustomKey')).toBe('CustomKey')
    expect(getMetadataBlockLabel('ifd0')).toBe('IFD0')
    expect(getMetadataBlockLabel('gps')).toBe('GPS')
    expect(getMetadataBlockLabel('info')).toBe('Info PDF')
    expect(getMetadataBlockLabel('lain')).toBe('lain')
  })

  it('membuat entri dengan id aman dan nilai terformat', () => {
    const entry = createMetadataEntry(
      'ifd0',
      'Artist',
      'Budi <img src=x onerror=alert(1)>',
    )
    expect(entry).toMatchObject({
      id: 'ifd0:Artist',
      block: 'ifd0',
      key: 'Artist',
      label: 'Artis',
      value: 'Budi <img src=x onerror=alert(1)>',
      sensitive: true,
    })

    const custom = createMetadataEntry('xmp', 'Title', 'x', {
      label: 'Judul XMP',
      sensitive: false,
      id: 'custom',
    })
    expect(custom.id).toBe('custom')
    expect(custom.label).toBe('Judul XMP')
    expect(custom.sensitive).toBe(false)
  })

  it('meratakan output exifr tanpa duplikasi id dan aman dari key prototipe', () => {
    const raw = JSON.parse(
      '{"ifd0":{"Make":"Cam","__proto__":"polluted","constructor":"ctor"},"exif":{"DateTimeOriginal":"2024:01:02 03:04:05"},"gps":null,"xmp":{"Title":"Judul"}}',
    ) as Record<string, unknown>

    const entries = flattenMetadataRecord(raw)
    const ids = entries.map((entry) => entry.id)
    expect(ids).toContain('ifd0:Make')
    expect(ids).toContain('ifd0:__proto__')
    expect(ids).toContain('ifd0:constructor')
    expect(ids).toContain('exif:DateTimeOriginal')
    expect(ids).toContain('xmp:Title')
    expect(entries).toHaveLength(5)
    expect(Object.prototype).not.toHaveProperty('polluted')
    expect(flattenMetadataRecord(null)).toEqual([])
    expect(flattenMetadataRecord([])).toEqual([])
  })

  it('menghapus duplikat berdasarkan id', () => {
    const entries: MetadataEntry[] = [
      createMetadataEntry('ifd0', 'Make', 'A'),
      createMetadataEntry('ifd0', 'Make', 'B'),
      createMetadataEntry('gps', 'GPSLatitude', '1, 2, 3'),
    ]
    expect(dedupeMetadataEntries(entries).map((entry) => entry.value)).toEqual([
      'A',
      '1, 2, 3',
    ])
  })

  it('membandingkan sebelum dan sesudah dengan verifikasi metadata sensitif', () => {
    const before = [
      createMetadataEntry('ifd0', 'Make', 'SafeCam'),
      createMetadataEntry('ifd0', 'Artist', 'Budi'),
      createMetadataEntry('jfif', 'JFIFVersion', '1.01'),
      createMetadataEntry('gps', 'GPSLatitude', '6, 12, 30'),
    ]
    const afterClean = [createMetadataEntry('jfif', 'JFIFVersion', '1.01')]

    const clean = buildMetadataComparison('image', before, afterClean)
    expect(clean.beforeCount).toBe(4)
    expect(clean.afterCount).toBe(1)
    expect(clean.removed).toHaveLength(3)
    expect(clean.sensitiveRemovedCount).toBe(3)
    expect(clean.remainingSensitive).toHaveLength(0)
    expect(clean.verified).toBe(true)
    expect(clean.summary).toContain('3 metadata sensitif dihapus')

    const leaky = buildMetadataComparison('image', before, [
      createMetadataEntry('gps', 'GPSLatitude', '6, 12, 30'),
    ])
    expect(leaky.verified).toBe(false)
    expect(leaky.remainingSensitive).toHaveLength(1)
    expect(leaky.summary).toContain('1 masih tersisa')
  })
})
