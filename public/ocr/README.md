# Aset OCR Lokal (Tugas 3.1)

Direktori `public/ocr/` menyimpan aset statis OCR agar SafeClean (PrivasiDoc) tetap 100% client-side dan tidak memanggil CDN eksternal.

## Versi dan Sumber

- `tesseract.js`: **7.0.0** (`node_modules/tesseract.js`); `worker.min.js` disalin dari `dist/worker.min.js`.
- `tesseract.js-core`: **7.0.0** (`node_modules/tesseract.js-core`); `tesseract-core-lstm.js` dan `tesseract-core-lstm.wasm` disalin langsung dari paket terinstal.
- `tessdata_fast`: repo resmi `https://github.com/tesseract-ocr/tessdata_fast`, commit `88169441a5a6de8aa40939d709b3db1ab4270774`.
  - `eng.traineddata`: `https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/88169441a5a6de8aa40939d709b3db1ab4270774/eng.traineddata`
  - `ind.traineddata`: `https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/88169441a5a6de8aa40939d709b3db1ab4270774/ind.traineddata`
  - Model diunduh dari upstream resmi lalu diprekompresi lokal dengan Node.js `zlib.gzipSync(raw, { level: 9 })`.

## Pemeriksaan Sidecar

- `tesseract-core-lstm.js` membutuhkan satu sidecar, yaitu `tesseract-core-lstm.wasm`, dan me-resolve-nya melalui `locateFile("tesseract-core-lstm.wasm", ...)` dengan fallback `fa + "tesseract-core-lstm.wasm"`.
- Di dalam Web Worker, basis `fa` adalah lokasi `self.location.href` (worker), sehingga `worker.min.js`, `tesseract-core-lstm.js`, dan `tesseract-core-lstm.wasm` harus berada di direktori `/ocr/` yang sama.
- Tidak diperlukan file `*.wasm.js`, SIMD, atau relaxed-SIMD; hanya lima aset minimal di bawah ini.

## Manifest Aset

<!-- OCR_ASSET_MANIFEST_START -->
| File | Ukuran (byte) | SHA-256 |
| --- | ---: | --- |
| `worker.min.js` | 111307 | `576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d` |
| `tesseract-core-lstm.js` | 89261 | `6510efc4e8b45c5465df30679b9911ffe0071cd2ee982fa064e6f5136ef2de85` |
| `tesseract-core-lstm.wasm` | 2855361 | `66b17df6e20c5329a17ffa9c202a47eaa3e32500b253d4c7f38e7f2bc01457c3` |
| `eng.traineddata.gz` | 1962155 | `b130d16b69e3888bc099133991a50a5b50e1da0e3ff6ca31a5496fab0fb386c3` |
| `ind.traineddata.gz` | 607367 | `77f5b42d0c0f6392126808dee2d5ed9c2a9b3ffb9f710a7aa28e94cd8996e86d` |
<!-- OCR_ASSET_MANIFEST_END -->

### Raw traineddata sebelum gzip

<!-- OCR_RAW_MANIFEST_START -->
| File | Ukuran (byte) | SHA-256 |
| --- | ---: | --- |
| `eng.traineddata` | 4113088 | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |
| `ind.traineddata` | 1122661 | `69786901da87ab8766c1ea7fbb10b28f2110c14da3f6c8f2735df131fba95d88` |
<!-- OCR_RAW_MANIFEST_END -->

## Kontrak Integrasi 3.2

Saat 3.2 mengimplementasikan OCR, gunakan konfigurasi eksplisit berikut dan jangan mengandalkan nilai default library:

- Muat `tesseract.js` secara lazy dengan dynamic `import('tesseract.js')`, bukan static import.
- `workerPath: '/ocr/worker.min.js'`.
- `corePath: '/ocr/tesseract-core-lstm.js'` (path file spesifik, bukan direktori, agar varian SIMD/relaxed tidak dicari).
- `langPath: '/ocr'`.
- `gzip: true` untuk membaca `eng.traineddata.gz` dan `ind.traineddata.gz`.
- `workerBlobURL: false` agar worker same-origin dan basis `locateFile` tetap `/ocr/` untuk sidecar `tesseract-core-lstm.wasm`.
- `cacheMethod: 'none'` agar model bahasa tidak ditulis ke IndexedDB.
- Panggil `worker.terminate()` di blok `finally` pada semua jalur (sukses, batal, error, dan cleanup sesi).

Bundle pihak ketiga `worker.min.js` masih memuat string URL default CDN (jsDelivr) sebagai fallback internal. String tersebut tidak boleh dan tidak akan dipanggil karena `workerPath`, `corePath`, dan `langPath` di-override eksplisit ke aset lokal `/ocr/`. Audit 3.2 wajib memastikan tidak ada request ke CDN saat OCR aktif.

Saat smoke test deploy 3.2, periksa header `Content-Type` dan `Content-Encoding` untuk file `/ocr/*.traineddata.gz` serta `/ocr/*.wasm`. `tesseract.js` memeriksa magic gzip dan melakukan gunzip bila perlu, tetapi perilaku provider harus diverifikasi agar unduhan model dan WASM tetap benar.
