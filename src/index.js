// Backend perantara Kaiwa NihongoKu — versi Cloudflare Workers.
//
// Aplikasi Android memanggil Worker ini; Worker memanggil NVIDIA
// Nemotron 3 Ultra dengan kunci dari Workers secret NVIDIA_API_KEY.
// Kunci NVIDIA tidak pernah ada di APK, HP pengguna, chat, atau repo.
//
// Penjaga penyalahgunaan (setara server.py):
// - Kode akses bersama (secret KAIWA_ACCESS_CODE) dari aplikasi.
// - Batas per IP+perangkat dan batas global per menit/hari, dihitung
//   persis oleh satu Durable Object SQLite (UsageCounter).
// - Model, prompt sistem, dan batas token ditetapkan server.

const MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
const DEFAULT_NVIDIA_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const MAX_TOKENS = 350;
const MAX_BODY_BYTES = 20000;

const SCENARIOS = {
  "n5-perkenalan": ["N5", "pria anime muda cerah energik bernama Tanaka",
    "perkenalan diri: nama, asal, hobi"],
  "n4-telepon-izin": ["N4", "wanita cerah bernama Sato, atasan pengguna",
    "telepon izin terlambat karena kereta"],
  "n3-wawancara": ["N3", "pria anime muda cerah energik bernama Tanaka, pewawancara kerja",
    "wawancara kerja: alasan melamar, kelebihan, pertanyaan balik"],
  "kaigo-sapaan": ["N4", "wanita cerah bernama Sato, pasien lansia",
    "SSW Kaigo: menyapa pasien, kondisi badan, tawaran bantuan"],
  "pertanian-lapor": ["N4", "pria anime muda cerah energik bernama Tanaka, atasan pertanian",
    "SSW Pertanian: lapor panen tomat, jumlah kotak, konfirmasi tugas besok"],
  "jidousha-lapor": ["N4", "pria anime muda cerah energik bernama Tanaka, senior bengkel",
    "SSW Jidousha Seibi: lapor ganti oli, pengecekan akhir, urutan rem lalu ban"],
};

function systemPrompt(scenarioId) {
  const [level, persona, goal] = SCENARIOS[scenarioId];
  return (
    `Kamu adalah tokoh latihan kaiwa bahasa Jepang: ${persona}. ` +
    `Level bahasa pengguna ${level}; pakai kosakata dan bunpou setara ${level} saja, ` +
    "kalimat pendek 1-2 kalimat, natural dan ramah. " +
    `Situasi: ${goal}. Lanjutkan percakapan sesuai tujuan, tanya satu hal berikutnya. ` +
    "Pengguna adalah pembelajar Indonesia. Bila kalimat pengguna salah atau kurang sopan, " +
    "koreksi sederhana dalam Bahasa Indonesia, jangan menghakimi. " +
    "Jawab HANYA JSON valid tanpa markdown dengan kunci: " +
    "reply_ja (balasan tokoh bahasa Jepang), reply_id (arti Indonesia balasan), " +
    "correction_id (koreksi sederhana Bahasa Indonesia, kosong bila sudah bagus), " +
    "next_prompt_id (petunjuk singkat Bahasa Indonesia apa yang sebaiknya dikatakan pengguna berikutnya), " +
    "done (true bila tujuan percakapan selesai)."
  );
}

function jsonResponse(code, obj) {
  return new Response(JSON.stringify(obj), {
    status: code,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function positiveInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function limitsFrom(env) {
  return {
    perMinute: positiveInt(env.KAIWA_MAX_PER_MINUTE, 10),
    perDay: positiveInt(env.KAIWA_MAX_PER_DAY, 200),
    globalPerMinute: positiveInt(env.KAIWA_MAX_GLOBAL_PER_MINUTE, 20),
    globalPerDay: positiveInt(env.KAIWA_MAX_GLOBAL_PER_DAY, 500),
  };
}

// Perbandingan waktu-tetap supaya kode akses tidak bisa ditebak
// dari selisih waktu jawaban.
function safeEqual(given, expected) {
  const a = new TextEncoder().encode(String(given || ""));
  const b = new TextEncoder().encode(String(expected || ""));
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a[i] || 0) ^ (b[i] || 0);
  }
  return diff === 0 && b.length > 0;
}

function parseReply(content) {
  const text = String(content || "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const data = JSON.parse(text.slice(start, end + 1));
      return {
        reply_ja: String(data.reply_ja || "").trim().slice(0, 400),
        reply_id: String(data.reply_id || "").trim().slice(0, 400),
        correction_id: String(data.correction_id || "").trim().slice(0, 400),
        next_prompt_id: String(data.next_prompt_id || "").trim().slice(0, 300),
        done: Boolean(data.done),
      };
    } catch {
      // jatuh ke teks apa adanya di bawah
    }
  }
  return {
    reply_ja: text.slice(0, 400),
    reply_id: "",
    correction_id: "",
    next_prompt_id: "Lanjutkan percakapan dengan kalimat sederhana.",
    done: false,
  };
}

async function callNvidia(env, scenarioId, history, userText) {
  const messages = [{ role: "system", content: systemPrompt(scenarioId) }];
  for (const item of history.slice(-8)) {
    const role = item && item.role;
    const content = String((item && item.content) || "").slice(0, 500);
    if ((role === "user" || role === "assistant") && content) {
      messages.push({ role, content });
    }
  }
  messages.push({ role: "user", content: userText.slice(0, 500) });

  const resp = await fetch(env.NVIDIA_API_URL || DEFAULT_NVIDIA_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.NVIDIA_API_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      messages,
      temperature: 0.7,
      top_p: 0.95,
      max_tokens: MAX_TOKENS,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (!resp.ok) {
    const err = new Error(`nvidia-${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  const payload = await resp.json();
  const content = payload.choices[0].message.content;
  return parseReply(content);
}

async function checkUsage(env, bucket) {
  if (!env.USAGE_COUNTER) {
    // Binding Durable Object tidak terpasang: tutup rapat, jangan
    // layani chat tanpa penjaga batas pemakaian.
    return { configured: false, allowed: false };
  }
  const id = env.USAGE_COUNTER.idFromName("kaiwa-usage");
  const stub = env.USAGE_COUNTER.get(id);
  const resp = await stub.fetch("https://usage-counter/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bucket, limits: limitsFrom(env) }),
  });
  if (!resp.ok) throw new Error("usage-counter-gagal");
  const data = await resp.json();
  return { configured: true, allowed: Boolean(data.allowed) };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse(200, {
        ok: true,
        service: "nihongoku-kaiwa-backend",
        model: MODEL,
        nvidia_key_configured: Boolean(env.NVIDIA_API_KEY),
        access_code_configured: Boolean(env.KAIWA_ACCESS_CODE),
      });
    }

    if (request.method !== "POST" || url.pathname !== "/kaiwa/chat") {
      return jsonResponse(404, { error: "tidak ditemukan" });
    }

    if (!env.NVIDIA_API_KEY || !env.KAIWA_ACCESS_CODE) {
      return jsonResponse(503, { error: "backend belum dikonfigurasi pemilik server" });
    }
    if (!safeEqual(request.headers.get("X-Kaiwa-Access-Code"), env.KAIWA_ACCESS_CODE)) {
      return jsonResponse(401, { error: "kode akses backend salah" });
    }

    let data;
    try {
      const text = await request.text();
      if (!text || text.length > MAX_BODY_BYTES) throw new Error("ukuran");
      data = JSON.parse(text);
    } catch {
      return jsonResponse(400, { error: "permintaan tidak valid" });
    }

    const scenarioId = String(data.scenario_id || "");
    const userText = String(data.user_text || "").trim();
    const history = Array.isArray(data.history) ? data.history : [];
    const deviceId = String(data.device_id || "").slice(0, 64);
    if (!(scenarioId in SCENARIOS) || !userText) {
      return jsonResponse(400, { error: "skenario atau ucapan tidak valid" });
    }

    const ip = request.headers.get("CF-Connecting-IP")
      || (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim()
      || "unknown";
    let usage;
    try {
      usage = await checkUsage(env, `${ip}|${deviceId}`);
    } catch {
      return jsonResponse(503, { error: "penjaga batas pemakaian tidak tersedia" });
    }
    if (!usage.configured) {
      return jsonResponse(503, { error: "backend belum dikonfigurasi pemilik server" });
    }
    if (!usage.allowed) {
      return jsonResponse(429, { error: "batas pemakaian backend tercapai, coba lagi nanti" });
    }

    let reply;
    try {
      reply = await callNvidia(env, scenarioId, history, userText);
    } catch (err) {
      if (err && err.status) {
        return jsonResponse(err.status === 429 ? 429 : 502, {
          error: `NVIDIA menjawab ${err.status}; coba lagi nanti`,
        });
      }
      return jsonResponse(502, { error: "backend tidak bisa menghubungi NVIDIA" });
    }
    if (!reply.reply_ja) {
      return jsonResponse(502, { error: "balasan AI kosong" });
    }
    return jsonResponse(200, reply);
  },
};

// Satu Durable Object SQLite untuk semua penghitung: prosesnya
// single-threaded, jadi cek-dan-tambah batas bersifat atomik dan
// persis, sama seperti SQLite di server.py.
export class UsageCounter {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS usage (" +
      "bucket TEXT, minute INTEGER, day TEXT, count INTEGER, " +
      "PRIMARY KEY (bucket, minute, day))"
    );
    this.lastCleanupDay = "";
  }

  countFor(bucket, minute, day, perMinute, perDay) {
    const byMinute = this.sql.exec(
      "SELECT COALESCE(SUM(count),0) AS total FROM usage WHERE bucket=? AND minute=?",
      bucket, minute
    ).one().total;
    if (byMinute >= perMinute) return false;
    const byDay = this.sql.exec(
      "SELECT COALESCE(SUM(count),0) AS total FROM usage WHERE bucket=? AND day=?",
      bucket, day
    ).one().total;
    return byDay < perDay;
  }

  increment(bucket, minute, day) {
    this.sql.exec(
      "INSERT INTO usage(bucket, minute, day, count) VALUES (?,?,?,1) " +
      "ON CONFLICT(bucket, minute, day) DO UPDATE SET count=count+1",
      bucket, minute, day
    );
  }

  async fetch(request) {
    const { bucket, limits } = await request.json();
    const now = Date.now();
    const minute = Math.floor(now / 60000);
    const day = new Date(now).toISOString().slice(0, 10);

    if (this.lastCleanupDay !== day) {
      this.lastCleanupDay = day;
      const cutoff = new Date(now - 2 * 86400000).toISOString().slice(0, 10);
      this.sql.exec("DELETE FROM usage WHERE day < ?", cutoff);
    }

    const allowed =
      this.countFor("global", minute, day, limits.globalPerMinute, limits.globalPerDay) &&
      this.countFor(bucket, minute, day, limits.perMinute, limits.perDay);
    if (allowed) {
      this.increment("global", minute, day);
      this.increment(bucket, minute, day);
    }
    return jsonResponse(200, { allowed });
  }
}
