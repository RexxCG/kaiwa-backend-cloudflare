# Panduan Deploy Backend Kaiwa ke Cloudflare Workers Gratis

Status apa adanya (21 Des 2026): paket Worker sudah siap dan teruji
lokal, tetapi **belum ada alamat publik HTTPS** karena deploy
membutuhkan akun Cloudflare milik pengguna sendiri. Tidak ada akun
yang dibuat atas nama pengguna, dan tidak ada kunci apa pun di
berkas-berkas ini. Jalur ini dipilih karena Render meminta kartu
kredit saat membuat Blueprint; Workers Free tidak meminta kartu
untuk layanan gratisnya — bila Cloudflare tetap meminta kartu di
akunmu, berhenti dan jangan isi, laporkan ke akbar.

## Limit Workers gratis yang terverifikasi

- **100.000 permintaan/hari** per akun (reset 00.00 UTC) dan burst
  1.000 permintaan/menit. Batas global backend kita sendiri hanya
  500 chat/hari, jauh di bawahnya.
- **CPU 10 ms per permintaan** — yang dihitung waktu CPU bekerja,
  bukan waktu menunggu jawaban NVIDIA, jadi cukup untuk backend
  perantara kecil ini.
- Durable Object SQLite (penghitung batas pemakaian) termasuk di
  paket gratis: 100.000 permintaan/hari dan 100.000 baris
  tertulis/hari; pemakaian kita hanya ±2 baris per chat.
- **Tidak tidur** seperti Render gratis: tidak ada tunggu bangun
  semenit pada kaiwa pertama.
- Alamat gratis berbentuk
  `https://nihongoku-kaiwa-backend.<subdomainmu>.workers.dev`
  dengan HTTPS otomatis, tanpa domain sendiri.

## Batas pemakaian (tetap, sama seperti backend VM/Render)

Per IP+perangkat 10/menit dan 200/hari; global 20/menit dan
500/hari, dihitung persis oleh satu Durable Object SQLite.
Model (`nvidia/nemotron-3-ultra-550b-a55b`), prompt sistem, dan
batas 350 token dikunci server; aplikasi tidak bisa menggantinya.
Nilai batas ada di `[vars]` pada `wrangler.toml`.

## Langkah yang harus dilakukan pengguna sendiri

### Jalur A — dari HP/browser lewat GitHub (tanpa terminal)

1. **Kunci NVIDIA** (kalau belum punya): buat akun NVIDIA Developer
   gratis di build.nvidia.com, buka halaman model Nemotron 3 Ultra,
   tekan **Generate API Key**. Jangan kirim kunci itu lewat chat.
2. **Repo GitHub**: buat repo baru (boleh privat), unggah **isi**
   folder paket ini ke akar repo — `wrangler.toml` harus berada di
   akar repo, bersama `src/`, `package.json`, dan berkas lainnya.
   Jangan unggah berkas rahasia apa pun — memang tidak ada di paket
   ini.
3. **Akun Cloudflare**: daftar gratis di dash.cloudflare.com
   (email + kata sandi, verifikasi email). Pilih paket **Free**
   bila ditawari pilihan; jangan isi kartu kredit.
4. Di dashboard buka **Workers & Pages → Create**, pilih opsi
   **import a repository / Connect GitHub**, izinkan Cloudflare
   mengakses repo langkah 2 (pilih hanya repo itu bila bisa).
5. Nama proyek harus persis **`nihongoku-kaiwa-backend`** (sama
   dengan `name` di `wrangler.toml`, kalau beda build gagal).
   Deploy command: `npx wrangler deploy`. Root directory kosong/`/`.
   Lalu **Save and Deploy**. Deploy pertama mungkin memintamu
   memilih subdomain `workers.dev` — pilih nama bebasmu, itu yang
   menjadi bagian alamat backend.
6. Setelah deploy selesai, buka Worker-nya →
   **Settings → Variables and Secrets → Add**, tambahkan dua
   rahasia dengan **Type: Secret** (bukan Text):
   - `NVIDIA_API_KEY` = kunci dari langkah 1
   - `KAIWA_ACCESS_CODE` = kode akses buatan sendiri, acak dan
     panjang (ini yang nanti dimasukkan di aplikasi; bukan kunci
     NVIDIA). Simpan salinannya di tempat aman — Cloudflare tidak
     bisa menampilkan lagi nilai secret sesudah disimpan.
   Lalu tekan **Deploy** untuk menerapkan.
7. **Uji**: buka `https://<alamat-worker>/health` di browser.
   Harus muncul `"ok": true` dengan `nvidia_key_configured: true`
   dan `access_code_configured: true`.
8. **Di aplikasi NihongoKu**: Kaiwa Suara → Sambungan AI → isi
   alamat HTTPS langkah 7 (tanpa `/health`) dan kode akses
   langkah 6, lalu **Tes sambungan**.

### Jalur B — dari laptop lewat Wrangler CLI

Butuh Node.js terpasang. Di folder paket ini:

```bash
npm install
npx wrangler login        # membuka browser untuk masuk Cloudflare
npx wrangler deploy       # deploy pertama; pilih subdomain workers.dev bila diminta
npx wrangler secret put NVIDIA_API_KEY      # tempel kunci saat diminta
npx wrangler secret put KAIWA_ACCESS_CODE   # tempel kode akses buatanmu
```

`secret put` meminta nilai secara interaktif (tidak masuk riwayat
terminal) dan langsung menerapkannya. Sesudah itu uji `/health`
dan isi aplikasi seperti langkah 7–8 jalur A.

## Uji lokal (sudah dijalankan akbar)

- `npm test` — 7 test lolos: health tanpa membocorkan rahasia,
  chat tanpa rahasia 503, kode salah 401, skenario salah 400,
  chat berhasil, balasan non-JSON, batas per menit dan global
  ditegakkan persis, NVIDIA 429 diteruskan sebagai 429
  (NVIDIA ditiru lokal; panggilan NVIDIA asli belum terbukti
  karena belum ada kunci).
- `npx wrangler deploy --dry-run` — konfigurasi valid, Worker
  10,25 KiB (gzip 3,71 KiB), binding Durable Object terbaca.

## Catatan keamanan

- Kunci NVIDIA hanya ada sebagai Workers secret; tidak di repo,
  tidak di APK, tidak di chat.
- Kode akses adalah penjaga bersama sederhana, bukan akun
  pengguna. Siapa pun yang tahu alamat + kode akses bisa memakai
  kuota sampai batas global 500/hari; jangan sebarkan kode akses
  ke publik.
- Endpoint gratis NVIDIA adalah untuk prototipe/pengembangan,
  bukan produksi melayani pengguna umum; masukan/keluaran dapat
  dicatat NVIDIA. Jangan kirim data pribadi rahasia lewat Kaiwa.
