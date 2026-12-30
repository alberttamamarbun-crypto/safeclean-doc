# SafeClean (PrivasiDoc) — Aturan Agen

## Stack & Batasan Arsitektur
- Gunakan Vanilla TypeScript + Vite 8 + CSS murni (JANGAN pasang React, Tailwind, atau UI framework lain).
- Paket utama terpasang: `scanic`, `@carboneio/pdf-lib`, `pdfjs-dist`, `exifr`, `tesseract.js`, `vite-plugin-pwa`, `vitest`.
- Muat library berat (`@carboneio/pdf-lib`, `pdfjs-dist`, `exifr`, `tesseract.js`) secara lazy lewat dynamic `import()`.
- JANGAN mengimpor atau memakai `crypto-js` secara langsung (sudah deprecated).
- JANGAN menjalankan `npm audit fix --force` atau menyetujui `postinstall` script `tesseract.js` (`allowScripts`).

## Aturan Keamanan WAJIB (Zero-Upload)
- Aplikasi harus 100% client-side dan tetap berjalan offline setelah aset dimuat.
- DILARANG menambahkan request ke server/CDN eksternal, analytics, atau font eksternal.
- Untuk `tesseract.js`, selalu arahkan `workerPath`, `corePath`, dan `langPath` ke aset lokal di `/ocr/`.
- Jangan aktifkan `detector: 'ml'` pada `scanic` kecuali bobot model `doccornernet_lean.bin` sudah di-self-host di `public/`.
- DILARANG memakai `innerHTML` untuk data dari pengguna, nama file, metadata EXIF, atau hasil OCR (wajib `textContent` / DOM API aman).
- DILARANG menyimpan file pengguna ke `localStorage` atau `IndexedDB` secara permanen; gunakan `Blob` di memori dan panggil `URL.revokeObjectURL()` saat selesai.
- Untuk redaksi PDF: WAJIB render ke Canvas -> gambar kotak sensor/watermark -> flatten jadi piksel -> bangun PDF baru -> jalankan OCR hanya SETELAH flatten -> verifikasi lapisan teks area sensor = 0 dengan `pdfjs-dist`.

## Cara Kerja
- Sebelum mengerjakan tugas baru, baca `docs/PLAN.md` untuk melihat posisi progres saat ini; perbarui status hanya setelah diminta dan tes lulus.
- Kerjakan satu tugas kecil per prompt dan jangan ubah file di luar cakupan tugas.
- Sebelum selesai, jalankan `npx tsc --noEmit`, `npm run build`, dan `npx vitest run` untuk memastikan tidak ada error.