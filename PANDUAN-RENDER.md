# Panduan Deploy Backend Kaiwa ke Render Gratis

Status apa adanya (20 Des 2026): paket deploy sudah siap di folder ini
(`render.yaml`, `Dockerfile`, `server.py`), tetapi **belum ada alamat
publik HTTPS** karena deploy Render membutuhkan akun Render milik
pengguna sendiri. Tidak ada akun yang dibuat atas nama pengguna, dan
tidak ada kunci apa pun di berkas-berkas ini.

## Limit Render gratis yang harus diketahui

- Layanan **tidur setelah 15 menit** tanpa permintaan masuk; permintaan
  pertama sesudahnya menunggu bangun **sampai sekitar semenit**
  (kaiwa pertama bisa terasa lambat, berikutnya normal).
- Jatah **750 jam jalan per bulan** per workspace, cukup untuk satu
  backend ini.
- Filesystem sementara: penghitung batas pemakaian (SQLite di `/tmp`)
  ter-reset saat layanan tidur/restart. Batas per menit tetap bekerja
  selama layanan bangun; batas harian bisa ter-reset lebih awal.
- RAM 512 MB, cukup untuk backend ini (Python pustaka standar saja).

## Langkah yang harus dilakukan pengguna sendiri

1. **Kunci NVIDIA** (kalau belum punya): buat akun NVIDIA Developer
   gratis di build.nvidia.com, buka halaman model Nemotron 3 Ultra,
   tekan **Generate API Key**. Jangan kirim kunci itu lewat chat.
2. **Akun Render**: daftar gratis di render.com (bisa pakai akun
   GitHub/Google). Tidak perlu kartu kredit untuk layanan gratis.
3. **Repo GitHub**: buat repo baru (boleh privat), unggah isi folder
   `kaiwa-backend` ini (minimal `server.py`, `Dockerfile`,
   `render.yaml`, `.dockerignore`). Jangan unggah berkas rahasia
   apa pun — memang tidak ada di folder ini.
4. **Deploy Blueprint**: di dashboard Render pilih **New → Blueprint**,
   hubungkan repo langkah 3. Render membaca `render.yaml` dan membuat
   layanan web gratis `nihongoku-kaiwa-backend` di region Singapore
   dengan health check `/health`.
5. **Isi rahasia saat diminta Render** (variabel `sync: false`):
   - `NVIDIA_API_KEY` = kunci dari langkah 1
   - `KAIWA_ACCESS_CODE` = kode akses buatan sendiri, acak dan
     panjang (ini yang nanti dimasukkan di aplikasi; bukan kunci
     NVIDIA)
   Nilai itu hanya tersimpan di dashboard Render.
6. Tunggu deploy selesai, Render memberi alamat publik berbentuk
   `https://nihongoku-kaiwa-backend.onrender.com` (nama persisnya
   bisa berbeda bila nama sudah dipakai orang lain).
7. **Uji**: buka `https://<alamat>/health` di browser. Harus muncul
   `"ok": true` dengan `nvidia_key_configured: true` dan
   `access_code_configured: true`. Permintaan pertama bisa menunggu
   sampai semenit karena layanan bangun dari tidur.
8. **Di aplikasi NihongoKu**: Kaiwa Suara → Sambungan AI → isi alamat
   HTTPS langkah 6 dan kode akses langkah 5, lalu **Tes sambungan**.

## Batas pemakaian (tetap, sama seperti di VM)

Per IP+perangkat 10/menit dan 200/hari; global 20/menit dan
500/hari. Model, prompt sistem, dan batas token dikunci server.
Diatur lewat variabel lingkungan di `render.yaml`; mengubahnya cukup
dari dashboard Render (Environment), tanpa mengubah kode.

## Catatan keamanan

- Kunci NVIDIA hanya ada di variabel rahasia Render; tidak di repo,
  tidak di APK, tidak di chat.
- Kode akses adalah penjaga bersama sederhana, bukan akun pengguna.
  Siapa pun yang tahu alamat + kode akses bisa memakai kuota sampai
  batas global; jangan sebarkan kode akses ke publik.
- Endpoint gratis NVIDIA adalah untuk prototipe/pengembangan, bukan
  produksi melayani pengguna umum; masukan/keluaran dapat dicatat
  NVIDIA. Jangan kirim data pribadi rahasia lewat Kaiwa.
