import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, { UsageCounter } from "../src/index.js";

// Shim ctx.storage.sql di atas SQLite bawaan Node, meniru API
// Durable Object SQLite yang dipakai UsageCounter.
function makeCounter() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      if (/^\s*SELECT/i.test(query)) {
        const rows = stmt.all(...params);
        return { one: () => rows[0] };
      }
      stmt.run(...params);
      return { one: () => undefined };
    },
  };
  return new UsageCounter({ storage: { sql } });
}

function makeEnv(overrides = {}) {
  const counter = makeCounter();
  return {
    NVIDIA_API_KEY: "kunci-uji-bukan-asli",
    KAIWA_ACCESS_CODE: "kode-uji",
    USAGE_COUNTER: {
      idFromName: () => "id-uji",
      get: () => ({ fetch: (url, init) => counter.fetch(new Request(url, init)) }),
    },
    ...overrides,
  };
}

function chatRequest(body, code = "kode-uji") {
  return new Request("https://kaiwa.contoh/kaiwa/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Kaiwa-Access-Code": code,
      "CF-Connecting-IP": "203.0.113.7",
    },
    body: JSON.stringify(body),
  });
}

const validBody = {
  scenario_id: "n5-perkenalan",
  user_text: "はじめまして。",
  history: [],
  device_id: "perangkat-uji",
};

function mockNvidia(content, status = 200) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /integrate\.api\.nvidia\.com/);
    const sent = JSON.parse(init.body);
    assert.equal(sent.model, "nvidia/nemotron-3-ultra-550b-a55b");
    assert.equal(sent.max_tokens, 350);
    assert.equal(init.headers.Authorization, "Bearer kunci-uji-bukan-asli");
    return new Response(
      JSON.stringify({ choices: [{ message: { content } }] }),
      { status, headers: { "Content-Type": "application/json" } }
    );
  };
  return () => { globalThis.fetch = original; };
}

test("health melaporkan konfigurasi tanpa nilai rahasia", async () => {
  const resp = await worker.fetch(
    new Request("https://kaiwa.contoh/health"), makeEnv());
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.equal(data.ok, true);
  assert.equal(data.nvidia_key_configured, true);
  assert.equal(data.access_code_configured, true);
  assert.ok(!JSON.stringify(data).includes("kunci-uji"));

  const kosong = await worker.fetch(
    new Request("https://kaiwa.contoh/health"), {});
  const dataKosong = await kosong.json();
  assert.equal(dataKosong.nvidia_key_configured, false);
  assert.equal(dataKosong.access_code_configured, false);
});

test("chat tanpa rahasia jujur 503, kode salah 401, skenario salah 400", async () => {
  let resp = await worker.fetch(chatRequest(validBody), {});
  assert.equal(resp.status, 503);

  resp = await worker.fetch(chatRequest(validBody, "salah"), makeEnv());
  assert.equal(resp.status, 401);

  resp = await worker.fetch(
    chatRequest({ ...validBody, scenario_id: "tidak-ada" }), makeEnv());
  assert.equal(resp.status, 400);
});

test("chat berhasil meneruskan balasan JSON model", async () => {
  const restore = mockNvidia(JSON.stringify({
    reply_ja: "はじめまして、田中です。",
    reply_id: "Salam kenal, saya Tanaka.",
    correction_id: "",
    next_prompt_id: "Sebutkan asalmu.",
    done: false,
  }));
  try {
    const resp = await worker.fetch(chatRequest(validBody), makeEnv());
    assert.equal(resp.status, 200);
    const data = await resp.json();
    assert.equal(data.reply_ja, "はじめまして、田中です。");
    assert.equal(data.done, false);
  } finally { restore(); }
});

test("balasan non-JSON model dipakai apa adanya", async () => {
  const restore = mockNvidia("こんにちは！");
  try {
    const resp = await worker.fetch(chatRequest(validBody), makeEnv());
    assert.equal(resp.status, 200);
    assert.equal((await resp.json()).reply_ja, "こんにちは！");
  } finally { restore(); }
});

test("batas per menit per IP+perangkat ditegakkan persis", async () => {
  const restore = mockNvidia('{"reply_ja":"はい。"}');
  try {
    const env = makeEnv({ KAIWA_MAX_PER_MINUTE: "2" });
    assert.equal((await worker.fetch(chatRequest(validBody), env)).status, 200);
    assert.equal((await worker.fetch(chatRequest(validBody), env)).status, 200);
    assert.equal((await worker.fetch(chatRequest(validBody), env)).status, 429);
  } finally { restore(); }
});

test("batas global ditegakkan lintas perangkat", async () => {
  const restore = mockNvidia('{"reply_ja":"はい。"}');
  try {
    const env = makeEnv({ KAIWA_MAX_GLOBAL_PER_MINUTE: "1" });
    assert.equal((await worker.fetch(chatRequest(validBody), env)).status, 200);
    const lain = { ...validBody, device_id: "perangkat-lain" };
    assert.equal((await worker.fetch(chatRequest(lain), env)).status, 429);
  } finally { restore(); }
});

test("NVIDIA 429 diteruskan sebagai 429", async () => {
  const restore = mockNvidia("{}", 429);
  try {
    const resp = await worker.fetch(chatRequest(validBody), makeEnv());
    assert.equal(resp.status, 429);
  } finally { restore(); }
});
