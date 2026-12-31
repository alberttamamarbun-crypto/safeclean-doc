# Progress & Plan — SafeClean (PrivasiDoc) v1.0

## Status Saat Ini
**Fase aktif:** Minggu 3 — OCR Lokal & Searchable PDF
- **Tugas berikutnya:** 3.3 `(F-06)` Mode salin teks & Searchable PDF dengan urutan wajib: redaksi → flatten → OCR → `verify()`
- **Blocker / Catatan:** `crypto-js@4.2.0` (deprecated), 4 *moderate* dev-only di `vite-plugin-pwa`, dan `postinstall` `tesseract.js` tidak di-approve — seluruhnya sudah dicatat di `docs/SECURITY.md`.

---

## Minggu 1: Pondasi PWA, CSP, & Scanner (Hari 1–7)
- [x] **1.1** Cek versi Node/Git, buat repo, init Vite Vanilla TS + install paket inti (`docs` + `AGENTS.md`)
- [x] **1.2** Pasang konfigurasi `vite-plugin-pwa`, `public/_headers` + `vercel.json` (CSP ketat), & deploy awal HTTPS (`https://safeclean-doc.vercel.app`)
- [x] **1.3** `(F-01)` Modul kamera `getUserMedia` + fallback `<input type="file" accept="image/*" capture="environment">`
- [x] **1.4** `(F-01)` Integrasi `scanic` (deteksi 4 sudut, editor geser manual, putar 90°, tanpa `detector: 'ml'` CDN)
- [x] **1.5** `(F-02)` 4 filter dokumen di Canvas + batas dimensi/piksel + simpan halaman sebagai `Blob`
## Minggu 2: Mesin Privasi & PDF Lengkap (Hari 8–14)
- [x] **2.1** `(F-03)` Metadata Inspector & Stripper (`exifr` + info PDF) dengan ringkasan sebelum/sesudah
- [x] **2.2** `(F-04)` Manual Redaction (sensor kotak/coretan permanen dengan rasterisasi ulang)
- [x] **2.3** `(F-05)` Watermark
- [x] **2.4** Kelola multi-halaman (gabung PDF lama + foto baru, urutkan, hapus, ingat filter terakhir) & ekspor PDF gabungan
- [x] **2.5** Preset kompresi (200KB/500KB/1MB), ekspor JPG, dan enkripsi AES-256

## Minggu 3: OCR Lokal, Web Worker, & Rust/WASM (Hari 15–22)
- [x] **3.1** `(F-06)` Self-host aset `tesseract.js` v7 (`worker`, `core`, `ind` & `eng` fast) di `public/ocr/`
- [x] **3.2** `(F-06)` Antrean OCR 1 halaman di Web Worker + tombol batal + `worker.terminate()` di `finally`
- [ ] **3.3** `(F-06)` Mode salin teks & Searchable PDF (wajib urutan: redaksi → flatten → OCR → `verify()`)
- [ ] **3.4** `(F-02)` Opsional: modul Rust → WASM buatan sendiri untuk filter hitam-putih adaptif

## Minggu 4: QA Otomatis, Uji HP, & Rilis (Hari 23–30)
- [ ] **4.1** `(F-08)` Kartu Privacy Receipt + tombol `navigator.share` + panduan uji DevTools/Mode Pesawat
- [ ] **4.2** Uji otomatis unit (Vitest) & E2E Zero-Exfiltration (0 byte keluar termasuk saat OCR aktif)
- [ ] **4.3** Uji keamanan mandiri OWASP (payload XSS di nama file/EXIF, file rusak, decompression bomb, CSP block)
- [ ] **4.4** Uji nyata di HP bersama 5–10 teman/keluarga, perbaiki bug, rapikan `README.md`, rilis `v1.0.0`

---

## Log Progres Harian (Singkat)
- **2026-12-30:** Cek versi Node (`v24.21.0`), npm (`11.19.0`), Git (`2.56.1`); inisialisasi Vite `8.4.6` Vanilla TS, Git lokal, instal paket inti & dev, audit dependensi (`crypto-js`, `glob`/`minimatch`, `tesseract.js postinstall`), dan susun 4 dokumen jangkar.
- **2026-12-30:** Selesai 1.2 — PWA (`generateSW`, `registerType: 'prompt'`), `src/core/session.ts` + 4 unit test Vitest, push ke GitHub (`alberttamamarbun-crypto/safeclean-doc`), tambah `vercel.json`, deploy HTTPS di Vercel (`Alberttama`), dan verifikasi 4 header CSP/keamanan via `curl.exe -I`.
- **2026-12-30:** Selesai 1.3 — `imageValidation.ts` (allowlist MIME, magic bytes, parser dimensi segmen JPEG/PNG/WebP, batas 15 MiB/8192 px/25 MP), `camera.ts`, `fileUpload.ts`, `preview.ts`, UI mobile-first tanpa `innerHTML`, dan 16 unit test Vitest lulus.
- **2026-12-30:** Selesai 1.4 — `quadGeometry.ts`, `documentScan.ts` (`scanic` mode `classical`, tanpa ML/CDN), `cornerEditor.ts` (Pointer Events + SVG aman), 27 unit test Vitest lulus, dan build sukses.
- **2026-12-30:** Selesai 1.5 — `imageFilters.ts` (4 filter + BW adaptif Bradley-Roth), `documentFilter.ts`, `filterPanel.ts`, simpan `ScannedPage` ke memori, 38 test Vitest lulus, build 423.12 KiB. **Minggu 1 selesai.**
- **2026-12-31:** Selesai 2.1 — `metadataSummary.ts`, `imageMetadata.ts`, `pdfMetadata.ts`, `metadataPanel.ts`, 57 test Vitest lulus, audit tanpa `innerHTML`, build sukses (14 entri precache / 509.06 KiB).
- **2026-12-31:** Selesai 2.2 — `redaction.ts`, `documentRedaction.ts`, `redactionEditor.ts`, 78 test Vitest lulus, audit tanpa API HTML terlarang, build sukses (14 entri precache / 524.61 KiB).
- **2026-12-31:** Selesai 2.3 — `watermark.ts`, `documentWatermark.ts`, `watermarkPanel.ts`, 102 test Vitest lulus, audit tanpa API HTML terlarang (22 file TS), build sukses (14 entri precache / 543.65 KiB).
- **2026-12-31:** Selesai 2.4 — UI multi-halaman, impor PDF lokal (worker `pdfjs-dist` `.js` lokal), lock per halaman, ingat filter terakhir, ekspor PDF lossless + verifikasi metadata bersih, 123 test Vitest lulus, audit bersih, build sukses (19 entri precache / 2.827,33 KiB).
- **2026-12-31:** Selesai 2.5 — `compression.ts`, `jpgExport.ts`, `pdfEncryption.ts` (AES-256 V5/R6 native `@carboneio/pdf-lib`), `exportFilename.ts`, `exportLimits.ts`, `exportPanel.ts`, 153 test Vitest lulus, audit bersih, build sukses (19 entri precache / 2850.29 KiB).
- **2026-12-31:** Selesai 3.1 — self-host 5 aset `tesseract.js` v7.0.0 (`worker.min.js`, `tesseract-core-lstm.js/.wasm`, `eng/ind.traineddata.gz` dari `tessdata_fast` commit `8816944`), `public/ocr/README.md`, `ocrAssets.test.ts`, Opsi  `vite.config.ts` (`gz` + 4 MiB), 159 test Vitest lulus, build sukses (24 entri precache / 8.343,89 KiB).
- **2026-12-31:** Selesai 3.2 — `ocr.ts` (dynamic import `tesseract.js` v7 lokal, `safeTerminate()` idempotent, stale gate, serial queue), `ocrPanel.ts`, helper pembersihan `ocrText` di `session.ts` + 6 hook mutasi `main.ts`, 177 test Vitest lulus, build sukses (24 entri precache / 8.369,18 KiB).