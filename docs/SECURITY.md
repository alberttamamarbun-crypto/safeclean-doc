# Security Architecture & Threat Model — SafeClean (PrivasiDoc)

## 1. Alur Data di Memori (DFD)
Seluruh pemrosesan berlangsung di dalam sandbox browser perangkat pengguna:

1. Input (Kamera / File lokal / PDF)
2. Validasi file (MIME allowlist, batas ukuran byte, batas dimensi piksel)
3. Web Worker & Canvas (`scanic` koreksi sudut -> filter -> redaksi piksel -> watermark)
4. OCR lokal opsional (`tesseract.js` dari `/ocr/`, dijalankan SETELAH flatten)
5. Rakit PDF baru (`@carboneio/pdf-lib`, `dedupeContent`, opsi AES-256)
6. Verifikasi (`pdfjs-dist` memastikan area redaksi = 0 teks; `exifr` memastikan metadata = 0)
7. Unduh / `navigator.share` -> bersihkan memori (`URL.revokeObjectURL`, `bitmap.close()`, `worker.terminate()`)

Tidak ada panah jaringan menuju backend, CDN eksternal, analytics, atau penyimpanan permanen.

## 2. Daftar Ancaman & Mitigasi (OWASP Top 10:2025 + STRIDE)
| Risiko | Kategori | Skenario Nyata | Mitigasi |
| :--- | :--- | :--- | :--- |
| Eksfiltrasi dokumen / skrip pihak ke-3 | A02:2025 Security Misconfiguration | Skrip liar atau CDN mengirim file pengguna keluar | Header CSP ketat (`connect-src 'self' blob: data:`, `default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`), tanpa analytics/font eksternal |
| Unduhan diam-diam oleh library | A03:2025 Supply Chain Failures | `tesseract.js` memanggil CDN default atau `scanic` `detector: 'ml'` mengambil bobot model `doccornernet_lean.bin` dari CDN | Self-host aset OCR di `public/ocr/`; nonaktifkan `detector: 'ml'` di v1 (kecuali file model ikut di-self-host); cek paket npm sebelum install & kunci `package-lock.json` |
| Teks sensitif tetap bisa di-copy | A06:2025 Insecure Design | Kotak hitam ditaruh sebagai overlay di atas teks PDF atau OCR dijalankan sebelum sensor | Wajib alur: render Canvas -> kotak sensor -> flatten piksel -> baru OCR -> `verify()` area sensor = 0 teks |
| Enkripsi PDF lemah | A04:2025 Cryptographic Failures | Memakai cipher lama (RC4) atau metadata tidak terenkripsi | Pakai `@carboneio/pdf-lib` yang default ke AES-256 dan ikut mengenkripsi properti dokumen & indirect strings |
| XSS lewat nama file / EXIF / hasil OCR | A05:2025 Injection | Nama file `<img src=x onerror=alert(1)>.jpg` atau teks OCR berbahaya dirender via `innerHTML` | Selalu tampilkan string dari file/EXIF/OCR memakai `textContent` atau DOM API aman — DILARANG pakai `innerHTML` untuk data pengguna |
| Tab HP hang / memori penuh (DoS lokal) | A10:2025 Mishandling of Exceptional Conditions | File rusak, PNG decompression bomb (file kecil tapi 25.000x25.000 px), atau 15 foto resolusi penuh di RAM | Validasi batas ukuran & total piksel sebelum alokasi Canvas, proses berurutan di Web Worker, tangani error di `try/catch/finally`, bersihkan bitmap/worker |
| Sisa data di browser bersama | Information Disclosure | Foto KTP tersimpan di `localStorage` atau `IndexedDB` | Jangan simpan dokumen ke storage permanen; hanya gunakan `Blob` sementara di RAM & panggil `URL.revokeObjectURL()` saat selesai |

## 3. Catatan Audit Dependensi (Risiko yang Dipantau)
Dicatat dari hasil pemeriksaan awal pada `2026-12-30`:

- **`crypto-js@4.2.0` (deprecated, dependensi turunan `@carboneio/pdf-lib@2.11.1`):** Tidak ada kerentanan aktif saat ini (`0 vulnerabilities`), tetapi sudah tidak dirawat pengembang aslinya. *Keputusan v1:* tetap dipakai secara tidak langsung melalui `@carboneio/pdf-lib` agar tidak menulis kriptografi sendiri; dilarang mengimpor `crypto-js` langsung di kode aplikasi; pantau rilis pengganti di `@carboneio/pdf-lib`.
- **`glob` (`9.0.0 - 13.0.7`, terpasang `11.1.0`) & `minimatch` (`7.0.0 - 11.0.7`) — 4 *moderate* (`npm audit`):** Berasal dari rantai `devDependencies` (`vite-plugin-pwa >=1.2.0` -> `workbox-build >=7.4.0`). *Reachability:* hanya berjalan di mesin build lokal saat `npm run build`, tidak ikut ke bundle produksi browser pengguna, dan tidak memproses input pengguna. *Keputusan:* tidak menjalankan `npm audit fix --force` (berisiko *downgrade* ke `vite-plugin-pwa@1.1.0`); pantau pembaruan `vite-plugin-pwa`.
- **`tesseract.js@7.0.0` (`postinstall: opencollective-postinstall || true`):** Skrip ditahan oleh `npm warn install-scripts` dan sengaja **tidak di-approve** karena hanya dipakai untuk pesan donasi, bukan fungsi OCR.

## 4. Header Keamanan Wajib (`public/_headers`)
Berlaku penuh saat hasil build (`dist/`) di-deploy ke HTTPS (saat dev lokal Vite DevTools tidak mengganggu produksi):
```
/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(self), microphone=(), geolocation=()
```

## 5. Cara Pengguna Memverifikasi Sendiri (Zero-Upload)
1. Buka aplikasi sekali agar aset PWA & model OCR tersimpan di cache browser.
2. Aktifkan **Mode Pesawat** (matikan Wi-Fi & paket data), lalu lakukan scan, hapus metadata, redaksi, dan ekspor PDF — seluruh alur harus tetap berjalan.
3. Atau buka **DevTools -> Network**, lakukan alur yang sama dari awal sampai unduh, dan pastikan tidak ada request `POST`/`PUT` maupun koneksi ke domain di luar situs aplikasi.

## 6. Pelaporan Celah Keamanan
Karena proyek ini open-source, laporan celah keamanan tidak diposting sebagai isu publik yang memuat eksploit detail, melainkan lewat GitHub Security Advisories repositori.