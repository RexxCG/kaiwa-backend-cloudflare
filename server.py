#!/usr/bin/env python3
"""Backend perantara Kaiwa NihongoKu.

Aplikasi Android memanggil backend ini; backend memanggil NVIDIA
Nemotron 3 Ultra dengan kunci dari penyimpanan rahasia server
(variabel lingkungan NVIDIA_API_KEY). Kunci NVIDIA tidak pernah
ada di APK, HP pengguna, chat, atau laporan.

Penjaga penyalahgunaan:
- Kode akses bersama (KAIWA_ACCESS_CODE) yang dimasukkan pengguna
  di aplikasi; ini bukan kunci NVIDIA.
- Batas per IP dan per perangkat per menit/hari.
- Model, prompt sistem, dan batas token ditetapkan server;
  aplikasi tidak bisa mengganti model atau prompt.
- Riwayat dan panjang masukan dibatasi.

Hanya pustaka standar Python 3.11+, tanpa dependensi.
Jalankan: NVIDIA_API_KEY=... KAIWA_ACCESS_CODE=... python3 server.py
"""
import hmac
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL = "nvidia/nemotron-3-ultra-550b-a55b"
NVIDIA_URL = os.environ.get(
    "NVIDIA_API_URL", "https://integrate.api.nvidia.com/v1/chat/completions"
)
NVIDIA_API_KEY = os.environ.get("NVIDIA_API_KEY", "")
ACCESS_CODE = os.environ.get("KAIWA_ACCESS_CODE", "")
PORT = int(os.environ.get("PORT", "8787"))
HOST = os.environ.get("HOST", "0.0.0.0")
DB_PATH = os.environ.get("KAIWA_DB", "kaiwa-usage.sqlite3")
MAX_PER_MINUTE = int(os.environ.get("KAIWA_MAX_PER_MINUTE", "10"))
MAX_PER_DAY = int(os.environ.get("KAIWA_MAX_PER_DAY", "200"))
# Batas global semua pemanggil: di belakang tunnel IP klien bisa
# tampak sama dan device_id bisa dipalsukan, jadi penjaga biaya
# terakhir adalah kuota global per menit/hari.
MAX_GLOBAL_PER_MINUTE = int(os.environ.get("KAIWA_MAX_GLOBAL_PER_MINUTE", "20"))
MAX_GLOBAL_PER_DAY = int(os.environ.get("KAIWA_MAX_GLOBAL_PER_DAY", "500"))
MAX_TOKENS = 350

SCENARIOS = {
    "n5-perkenalan": ("N5", "pria anime muda cerah energik bernama Tanaka",
                      "perkenalan diri: nama, asal, hobi"),
    "n4-telepon-izin": ("N4", "wanita cerah bernama Sato, atasan pengguna",
                        "telepon izin terlambat karena kereta"),
    "n3-wawancara": ("N3", "pria anime muda cerah energik bernama Tanaka, pewawancara kerja",
                     "wawancara kerja: alasan melamar, kelebihan, pertanyaan balik"),
    "kaigo-sapaan": ("N4", "wanita cerah bernama Sato, pasien lansia",
                     "SSW Kaigo: menyapa pasien, kondisi badan, tawaran bantuan"),
    "pertanian-lapor": ("N4", "pria anime muda cerah energik bernama Tanaka, atasan pertanian",
                        "SSW Pertanian: lapor panen tomat, jumlah kotak, konfirmasi tugas besok"),
    "jidousha-lapor": ("N4", "pria anime muda cerah energik bernama Tanaka, senior bengkel",
                       "SSW Jidousha Seibi: lapor ganti oli, pengecekan akhir, urutan rem lalu ban"),
}


def system_prompt(scenario_id: str) -> str:
    level, persona, goal = SCENARIOS[scenario_id]
    return (
        f"Kamu adalah tokoh latihan kaiwa bahasa Jepang: {persona}. "
        f"Level bahasa pengguna {level}; pakai kosakata dan bunpou setara {level} saja, "
        "kalimat pendek 1-2 kalimat, natural dan ramah. "
        f"Situasi: {goal}. Lanjutkan percakapan sesuai tujuan, tanya satu hal berikutnya. "
        "Pengguna adalah pembelajar Indonesia. Bila kalimat pengguna salah atau kurang sopan, "
        "koreksi sederhana dalam Bahasa Indonesia, jangan menghakimi. "
        "Jawab HANYA JSON valid tanpa markdown dengan kunci: "
        "reply_ja (balasan tokoh bahasa Jepang), reply_id (arti Indonesia balasan), "
        "correction_id (koreksi sederhana Bahasa Indonesia, kosong bila sudah bagus), "
        "next_prompt_id (petunjuk singkat Bahasa Indonesia apa yang sebaiknya dikatakan pengguna berikutnya), "
        "done (true bila tujuan percakapan selesai)."
    )


def usage_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS usage (bucket TEXT, minute INTEGER, day TEXT, count INTEGER, "
        "PRIMARY KEY (bucket, minute, day))"
    )
    return conn


def check_and_count(bucket: str, per_minute: int = MAX_PER_MINUTE,
                    per_day: int = MAX_PER_DAY) -> bool:
    """True bila masih dalam batas menit dan hari ini."""
    now = time.time()
    minute = int(now // 60)
    day = time.strftime("%Y-%m-%d", time.gmtime(now))
    conn = usage_db()
    try:
        with conn:
            row = conn.execute(
                "SELECT COALESCE(SUM(count),0) FROM usage WHERE bucket=? AND minute=?",
                (bucket, minute),
            ).fetchone()
            if row[0] >= per_minute:
                return False
            row = conn.execute(
                "SELECT COALESCE(SUM(count),0) FROM usage WHERE bucket=? AND day=?",
                (bucket, day),
            ).fetchone()
            if row[0] >= per_day:
                return False
            conn.execute(
                "INSERT INTO usage(bucket, minute, day, count) VALUES (?,?,?,1) "
                "ON CONFLICT(bucket, minute, day) DO UPDATE SET count=count+1",
                (bucket, minute, day),
            )
            conn.execute("DELETE FROM usage WHERE day < date('now','-2 day')")
        return True
    finally:
        conn.close()


def call_nvidia(scenario_id: str, history: list, user_text: str) -> dict:
    messages = [{"role": "system", "content": system_prompt(scenario_id)}]
    for item in history[-8:]:
        role = item.get("role")
        content = str(item.get("content", ""))[:500]
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})
    messages.append({"role": "user", "content": user_text[:500]})
    body = json.dumps({
        "model": MODEL,
        "messages": messages,
        "temperature": 0.7,
        "top_p": 0.95,
        "max_tokens": MAX_TOKENS,
        "stream": False,
        "chat_template_kwargs": {"enable_thinking": False},
    }).encode("utf-8")
    req = urllib.request.Request(
        NVIDIA_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {NVIDIA_API_KEY}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    content = payload["choices"][0]["message"]["content"]
    return parse_reply(content)


def parse_reply(content: str) -> dict:
    text = content.strip()
    start, end = text.find("{"), text.rfind("}")
    if start >= 0 and end > start:
        try:
            data = json.loads(text[start:end + 1])
            return {
                "reply_ja": str(data.get("reply_ja", "")).strip()[:400],
                "reply_id": str(data.get("reply_id", "")).strip()[:400],
                "correction_id": str(data.get("correction_id", "")).strip()[:400],
                "next_prompt_id": str(data.get("next_prompt_id", "")).strip()[:300],
                "done": bool(data.get("done", False)),
            }
        except (ValueError, TypeError):
            pass
    # Model tidak memberi JSON: pakai teksnya apa adanya sebagai balasan.
    return {
        "reply_ja": text[:400],
        "reply_id": "",
        "correction_id": "",
        "next_prompt_id": "Lanjutkan percakapan dengan kalimat sederhana.",
        "done": False,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "NihongoKuKaiwa/1.0"

    def log_message(self, fmt, *args):  # jangan catat isi percakapan/kunci
        pass

    def send_json(self, code: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self) -> bool:
        if not ACCESS_CODE:
            return False
        given = self.headers.get("X-Kaiwa-Access-Code", "")
        return hmac.compare_digest(given, ACCESS_CODE)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {
                "ok": True,
                "service": "nihongoku-kaiwa-backend",
                "model": MODEL,
                "nvidia_key_configured": bool(NVIDIA_API_KEY),
                "access_code_configured": bool(ACCESS_CODE),
            })
        else:
            self.send_json(404, {"error": "tidak ditemukan"})

    def do_POST(self):
        if self.path != "/kaiwa/chat":
            self.send_json(404, {"error": "tidak ditemukan"})
            return
        if not NVIDIA_API_KEY or not ACCESS_CODE:
            self.send_json(503, {"error": "backend belum dikonfigurasi pemilik server"})
            return
        if not self.authorized():
            self.send_json(401, {"error": "kode akses backend salah"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 20000:
                raise ValueError("ukuran permintaan tidak wajar")
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            self.send_json(400, {"error": "permintaan tidak valid"})
            return
        scenario_id = str(data.get("scenario_id", ""))
        user_text = str(data.get("user_text", "")).strip()
        history = data.get("history") if isinstance(data.get("history"), list) else []
        device_id = str(data.get("device_id", ""))[:64]
        if scenario_id not in SCENARIOS or not user_text:
            self.send_json(400, {"error": "skenario atau ucapan tidak valid"})
            return
        bucket = f"{self.client_address[0]}|{device_id}"
        if not check_and_count("global", MAX_GLOBAL_PER_MINUTE,
                               MAX_GLOBAL_PER_DAY) or not check_and_count(bucket):
            self.send_json(429, {"error": "batas pemakaian backend tercapai, coba lagi nanti"})
            return
        try:
            reply = call_nvidia(scenario_id, history, user_text)
        except urllib.error.HTTPError as e:
            code = 429 if e.code == 429 else 502
            self.send_json(code, {"error": f"NVIDIA menjawab {e.code}; coba lagi nanti"})
            return
        except Exception:
            self.send_json(502, {"error": "backend tidak bisa menghubungi NVIDIA"})
            return
        if not reply["reply_ja"]:
            self.send_json(502, {"error": "balasan AI kosong"})
            return
        self.send_json(200, reply)


if __name__ == "__main__":
    print(f"Kaiwa backend di port {PORT}, model {MODEL}, "
          f"kunci NVIDIA {'terkonfigurasi' if NVIDIA_API_KEY else 'BELUM ada'}, "
          f"kode akses {'terkonfigurasi' if ACCESS_CODE else 'BELUM ada'}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
