# PRD — SafeClean (PrivasiDoc) v1.0

## 1. Masalah & Tujuan
Aplikasi scanner dokumen populer umumnya membebani pengguna dengan watermark merek,
fitur berbayar, atau mengharuskan unggah dokumen sensitif ke server cloud.
SafeClean (PrivasiDoc) adalah PWA pemindai dan pembersih privasi dokumen yang
berjalan 100% lokal di perangkat pengguna (Zero-Upload & offline-ready).

## 2. Target Pengguna
- Mahasiswa & masyarakat umum: scan tugas, formulir, dan berkas pendaftaran tanpa watermark.
- Pelamar kerja & profesional (HR/admin/hukum): sanitasi metadata, sensor permanen, dan watermark dinamis sebelum mengirim dokumen sensitif.

## 3. Ruang Lingkup (Goals vs Non-Goals)
**Goals (MVP v1):**
- Scan kamera & impor foto/PDF lokal, koreksi sudut, dan filter dokumen.
- Inspeksi & penghapusan metadata (EXIF/GPS/XMP/IPTC/PDF) beserta ringkasan sebelum/sesudah.
- True Redaction (rasterisasi piksel) + verifikasi otomatis teks tersisa = 0.
- Smart Watermark miring dinamis ("Hanya untuk verifikasi [Tujuan] — [Tanggal]").
- OCR lokal (ind & eng) untuk salin teks dan Searchable PDF (self-hosted, offline).
- Preset kompresi (di bawah 200 KB, 500 KB, 1 MB), ekspor JPG/PDF, dan enkripsi AES-256.

**Non-Goals (Tidak Masuk v1):**
- Login akun, backend server, database cloud, atau sinkronisasi antar perangkat.
- Sistem folder/arsip dokumen di dalam aplikasi.
- OCR tulisan tangan bebas atau bahasa selain Indonesia/Inggris.
- Batch processing ratusan file sekaligus atau ekstensi browser.

## 4. Fitur Inti & Acceptance Criteria (Pass/Fail)
- **F-01 Scan & Koreksi Sudut:** Deteksi 4 sudut via `scanic`, editor geser manual, putar 90 derajat, dan fallback `<input type="file" accept="image/*" capture="environment">`.
  *Lulus jika:* sudut bisa disesuaikan manual di layar sentuh HP dan menghasilkan gambar lurus tanpa memotong teks utama.
- **F-02 Filter & Manajemen Halaman:** Filter Asli, Dokumen Cerah, Abu-abu, Hitam-Putih (termasuk modul Rust/WASM adaptif di Minggu 3); gabung PDF lama + foto baru, urutkan ulang, hapus halaman, ingat filter terakhir.
  *Lulus jika:* 10 halaman tugas bisa diproses berurutan tanpa tab browser crash.
- **F-03 Metadata Inspector & Stripper:** Membaca tag via `exifr` & metadata PDF, menampilkan daftar asli sebelum dihapus, dan mensterilkan hasil ekspor.
  *Lulus jika:* file keluaran memiliki 0 tag GPS/kamera/author tersisa (dicek ulang dengan `exifr` / reader PDF).
- **F-04 True Redaction & verify():** Render halaman PDF ke Canvas -> gambar kotak sensor -> flatten ke piksel -> bangun PDF baru -> verifikasi dengan `pdfjs-dist`.
  *Lulus jika:* teks di dalam area sensor tidak bisa di-copy dan `verify()` mengembalikan 0 karakter teks pada area tersebut.
- **F-05 Smart Watermark:** Pola tiling miring dengan teks kustom + tanggal otomatis + pengaturan transparansi.
  *Lulus jika:* watermark menyatu di piksel gambar dan tidak memakai watermark merek aplikasi.
- **F-06 OCR Lokal & Searchable PDF:** `tesseract.js` v7 (self-hosted di `/ocr/`) dengan bahasa `ind` & `eng`, antrean 1 halaman/waktu, tombol batal, dan `worker.terminate()` di blok `finally`.
  *Lulus jika:* bisa menyalin teks & membuat Searchable PDF saat Mode Pesawat aktif (setelah model ter-cache), serta OCR hanya berjalan SETELAH redaksi & flatten.
- **F-07 Kompresi, Ekspor, & Enkripsi:** Preset target ukuran (200 KB / 500 KB / 1 MB), ekspor PDF atau JPG bersih, enkripsi AES-256 (`@carboneio/pdf-lib`), tombol bagikan (`navigator.share`).
  *Lulus jika:* PDF terenkripsi meminta password saat dibuka di PDF reader eksternal dan metadata dokumen ikut terenkripsi.
- **F-08 Privacy Receipt:** Kartu ringkasan otomatis di layar simpan (jumlah metadata dihapus, status verifikasi teks redaksi, status koneksi lokal 0 byte) + panduan uji DevTools.

## 5. Model Data di Memori (Pengganti ERD)
Tidak ada database server. Semua data hidup sementara sebagai objek TypeScript:
- `DocumentSession`: id, pages (`ScannedPage[]`), exportPreset, watermarkConfig, createdAt.
- `ScannedPage`: id, sourceType (`camera` | `image` | `pdf`), originalMeta (`Record<string, string>`), blob (`Blob`), width, height, rotation, filter, redactions (`RedactionBox[]`), ocrText?.
- `RedactionBox`: x, y, w, h (ternormalisasi 0..1 agar akurat di berbagai resolusi).

## 6. Target Non-Fungsional & Keamanan
- Stack: Vanilla TypeScript + Vite 8 (`8.4.6`) + CSS murni + `vite-plugin-pwa` + `vitest`.
- Zero-Upload: 0 byte dokumen dikirim ke domain eksternal; lolos CSP ketat.
- Privacy Lifecycle: `URL.revokeObjectURL()` dipanggil saat halaman dihapus atau sesi direset.
- Keberhasilan v1: 100% tes unit & uji Zero-Exfiltration lulus; 5–10 pengguna nyata berhasil memindai tugas/dokumen dummy di HP masing-masing.

## 7. Milestone 30 Hari
- Minggu 1: Setup, CSP, HTTPS deploy, modul kamera + `scanic` + filter dasar.
- Minggu 2: Metadata stripper, True Redaction, Smart Watermark, multi-halaman PDF + AES-256.
- Minggu 3: OCR self-hosted + Searchable PDF + urutan aman redaksi -> OCR + modul Rust/WASM.
- Minggu 4: QA otomatis Zero-Exfiltration, uji HP nyata, Privacy Receipt, README & rilis v1.0.0.