# Backend Perantara Kaiwa NihongoKu

Aplikasi NihongoKu memanggil backend ini untuk latihan Kaiwa AI natural.
Backend memanggil NVIDIA Nemotron 3 Ultra
(`nvidia/nemotron-3-ultra-550b-a55b`) lewat endpoint OpenAI-compatible
`https://integrate.api.nvidia.com/v1/chat/completions`.

**Kunci API NVIDIA hanya ada di server ini** (variabel lingkungan
`NVIDIA_API_KEY` dari penyimpanan rahasia hosting). Kunci tidak pernah
ada di APK, HP pengguna, chat, atau laporan. Pengguna hanya memasukkan
alamat backend dan kode akses backend di aplikasi; kode akses itu bukan
kunci NVIDIA.

## Status jujur

Backend ini **sudah dibangun dan diuji lokal dengan NVIDIA tiruan**,
tetapi **belum terhubung ke server publik** dan **belum ada kunci NVIDIA
di server mana pun**. Supaya Kaiwa AI benar-benar hidup, pemilik harus:

1. Membuat akun NVIDIA Developer Program gratis di build.nvidia.com,
   membuka halaman model Nemotron 3 Ultra, dan menekan
   **Generate API Key** (kunci diawali `nvapi-`). Jangan kirim kunci
   itu lewat chat ke siapa pun.
2. Memilih hosting kecil yang bisa menjalankan Python/Docker dan
   menyediakan penyimpanan rahasia (secret environment variables),
   misalnya VPS kecil atau platform container. Biaya hosting
   bergantung penyedia dan **belum terverifikasi di sini**; NVIDIA
   sendiri gratis untuk prototipe dengan batas laju (dilaporkan sampai
   40 permintaan/menit untuk kebanyakan model, tanpa tagihan per
   token; batas harian yang diterbitkan berbeda antar sumber dan
   bisa berubah).
3. Menaruh di penyimpanan rahasia hosting:
   - `NVIDIA_API_KEY` = kunci NVIDIA dari langkah 1
   - `KAIWA_ACCESS_CODE` = kode akses buatan sendiri (acak, panjang)
   - opsional `KAIWA_MAX_PER_DAY` (bawaan 200), `KAIWA_MAX_PER_MINUTE`
     (bawaan 10), `PORT` (bawaan 8787)
4. Menjalankan backend (lihat bawah), memastikan HTTPS aktif
   (platform hosting biasanya memberi HTTPS otomatis; aplikasi
   menolak alamat backend bukan HTTPS kecuali localhost untuk uji).
5. Di aplikasi NihongoKu: Kaiwa Suara → Sambungan AI → isi alamat
   backend (mis. `https://kaiwa.contoh.com`) dan kode akses dari
   langkah 3, lalu **Tes sambungan**.

Catatan syarat NVIDIA: endpoint gratis build.nvidia.com adalah untuk
prototipe/pengembangan/pengujian, bukan produksi melayani pengguna
umum, dan masukan/keluaran dapat dicatat NVIDIA untuk meningkatkan
produknya. Jangan kirim data pribadi rahasia lewat Kaiwa.

## Menjalankan

Tanpa Docker (Python 3.11+):

```bash
NVIDIA_API_KEY=... KAIWA_ACCESS_CODE=... python3 server.py
```

Dengan Docker:

```bash
docker build -t nihongoku-kaiwa-backend .
docker run -p 8787:8787 \
  -e NVIDIA_API_KEY=... -e KAIWA_ACCESS_CODE=... \
  nihongoku-kaiwa-backend
```

(Kunci di perintah di atas hanya contoh bentuk; di hosting sungguhan
pakai penyimpanan rahasia platform, bukan menulis kunci di berkas.)

## Endpoint

- `GET /health` — status backend dan apakah kunci/kode sudah
  terkonfigurasi (tanpa menampilkan nilainya).
- `POST /kaiwa/chat` — header `X-Kaiwa-Access-Code`, isi JSON
  `scenario_id`, `user_text`, `history`, `device_id`. Model, prompt
  sistem, dan batas token ditetapkan server.

## Penjaga penyalahgunaan

Kode akses bersama, batas per IP+perangkat per menit/hari (SQLite),
model dan prompt dikunci server, riwayat maksimal 8 pesan, masukan
maksimal 500 karakter, keluaran maksimal 350 token, thinking model
dimatikan supaya balasan cepat dan pendek.

## Status di VM Muse ini (20 Des 2026, keputusan pengguna)

Backend berjalan di VM ini sebagai layanan terawasi:

- Proses: `server.py` hanya mendengar `127.0.0.1:8787`, dijalankan
  dan dipulihkan oleh `run-vm.sh` (idempoten). Cron pengawas
  `kaiwa-backend-watchdog` menjalankan skrip itu tiap 15 menit,
  termasuk setelah VM dimulai ulang/diganti, dan hanya melapor
  bila backend tetap tidak sehat.
- Rahasia hanya di `~/.config/nihongoku-kaiwa/env` (izin 600, di
  luar repo/APK/chat): `NVIDIA_API_KEY` masih KOSONG (pemilik
  belum menaruh kunci; jangan kirim kunci lewat chat — taruh
  langsung di berkas itu lalu jalankan `run-vm.sh` ulang, atau
  minta akbar membuka jalur aman penempatan rahasia),
  `KAIWA_ACCESS_CODE` sudah dibuat acak di berkas yang sama.
- Batas pemakaian: per IP+perangkat 10/menit dan 200/hari, plus
  batas global 20/menit dan 500/hari (penjaga biaya terakhir,
  karena di belakang tunnel IP klien bisa tampak sama). Model,
  prompt, dan token dikunci server; riwayat/masukan dibatasi.
- Teruji lokal 20 Des 2026: `/health` 200 dengan
  `nvidia_key_configured=false`; chat tanpa kunci NVIDIA jujur
  503; kode akses salah 401; skenario salah 400. Panggilan NVIDIA
  asli belum terbukti (belum ada kunci).

**Alamat publik HTTPS: BELUM tersedia dan tidak dikarang.** VM ini
berada di belakang NAT/proxy (IP privat, tanpa alamat masuk
publik). Yang sudah dicoba dan gagal persisnya: Cloudflare quick
tunnel ditolak provisioning 403; tunnel SSH (localhost.run)
diblokir proxy keluar; localtunnel tidak memberi URL. Karena itu
alamat bawaan di aplikasi TIDAK diubah — tidak ada URL stabil yang
jujur untuk ditanam. Yang dibutuhkan untuk alamat publik stabil:
salah satu dari (1) hosting kecil/domain milik pemilik yang
menjalankan backend ini dengan HTTPS, atau (2) akun Cloudflare +
domain pemilik untuk named tunnel ke VM ini, atau (3) mekanisme
ingress publik resmi dari platform Muse bila tersedia. Setelah
alamat HTTPS stabil ada dan teruji, alamat itu diisi di aplikasi
(Kaiwa Suara -> Sambungan AI) bersama kode akses dari berkas
rahasia di atas, atau ditanam sebagai bawaan pada rilis berikutnya.
