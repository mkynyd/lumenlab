#!/usr/bin/env node
/**
 * Provider key doctor.
 *
 *   npm run provider:doctor            # presence + endpoint summary
 *   npm run provider:doctor -- --live  # real Bailian Responses calls for the model matrix
 *
 * Prints only masked keys; never writes values to logs.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ENV_PATH = resolve(ROOT, ".env");

function loadEnv() {
  if (!existsSync(ENV_PATH)) return {};
  const out = {};
  for (const line of readFileSync(ENV_PATH, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

const env = { ...loadEnv(), ...process.env };
const providers = {
  bailian: ["BAILIAN_API_KEY", "DASHSCOPE_API_KEY"],
  mineru: ["MINERU_API_KEY", "MINERU_TOKEN"],
};

function pick(names) {
  for (const name of names) {
    const value = (env[name] || "").trim();
    if (value.length >= 8 && !/^(your-|<|\$\{)/i.test(value)) {
      return { name, value };
    }
  }
  return null;
}

function mask(value) {
  return `${value.slice(0, 4)}…${value.slice(-4)} (${value.length})`;
}

// 唯一在用的生成式供应商是百炼；矩阵与 task-routing 保持一致。
const CHAT_MATRIX = [
  { task: "通用对话（默认主力）", model: "deepseek-v4.1-flash-1214" },
  { task: "快速/OCR/标题/意图", model: "qwen3.8-flash" },
  { task: "旗舰/长文档/成果物", model: "qwen4-max" },
  { task: "Deep Research 专属", model: "kimi-k3.1-pro" },
];

console.log(`env file: ${ENV_PATH} ${existsSync(ENV_PATH) ? "" : "(missing)"}`);
console.log(`PROVIDER_KEYS_FROM_ENV=${env.PROVIDER_KEYS_FROM_ENV ?? "(unset, defaults to 1)"}`);

for (const [provider, names] of Object.entries(providers)) {
  const found = pick(names);
  console.log(
    `${provider.padEnd(10)} ${found ? `${found.name}=${mask(found.value)}` : `MISSING (${names.join(" / ")})`}`
  );
}

if (env.BAILIAN_WORKSPACE_ID) {
  const region = (env.BAILIAN_REGION || "cn-beijing").trim();
  const host =
    region === "ap-southeast-1"
      ? "ap-southeast-1.maas.aliyuncs.com"
      : "cn-beijing.maas.aliyuncs.com";
  console.log(`bailian workspace: ${env.BAILIAN_WORKSPACE_ID} (${region})`);
  console.log(`bailian origin: https://${env.BAILIAN_WORKSPACE_ID}.${host}`);
  console.log(
    `bailian chat base: https://${env.BAILIAN_WORKSPACE_ID}.${host}/compatible-mode/v1`
  );
}

if (!process.argv.includes("--live")) {
  console.log("\nAdd --live to probe every Bailian chat model and Bailian embedding.");
  process.exit(0);
}

async function probe({ label, url, key, body, ok }) {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // keep raw text for the report
    }
    const passed = response.ok && ok(json);
    const detail = json?.error?.message || text.replace(/\s+/g, " ").slice(0, 220);
    console.log(`\n[${passed ? "PASS" : "FAIL"}] ${label} HTTP ${response.status} ${Date.now() - started}ms`);
    console.log(detail);
    return { passed };
  } catch (error) {
    console.log(`\n[FAIL] ${label} network error: ${error.message}`);
    return { passed: false };
  }
}

const results = [];

const bailian = pick(providers.bailian);
const bailianOrigin = env.BAILIAN_WORKSPACE_ID
  ? `https://${env.BAILIAN_WORKSPACE_ID}.${
      (env.BAILIAN_REGION || "cn-beijing").trim() === "ap-southeast-1"
        ? "ap-southeast-1.maas.aliyuncs.com"
        : "cn-beijing.maas.aliyuncs.com"
    }`
  : null;
const bailianModel = (env.BAILIAN_TEST_MODEL || "").trim();
const chatMatrix = bailianModel
  ? [{ task: "自定义 BAILIAN_TEST_MODEL", model: bailianModel }]
  : CHAT_MATRIX;

if (bailian && bailianOrigin) {
  for (const entry of chatMatrix) {
    results.push(
      await probe({
        label: `bailian chat · ${entry.task} (${entry.model})`,
        url: `${bailianOrigin}/compatible-mode/v1/responses`,
        key: bailian.value,
        body: {
          model: entry.model,
          input: [{ role: "user", content: [{ type: "input_text", text: "只回复两个字：收到" }] }],
          max_output_tokens: 64,
          store: false,
          stream: false,
        },
        ok: (json) => json?.status === "completed",
      })
    );
  }
  results.push(
    await probe({
      label: "bailian embedding (qwen3-vl-embedding)",
      url: `${bailianOrigin}/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding`,
      key: bailian.value,
      body: {
        model: "qwen3-vl-embedding",
        input: { contents: [{ text: "ping" }] },
        parameters: { enable_fusion: false, dimension: 1024 },
      },
      ok: (json) => Array.isArray(json?.output?.embeddings) && json.output.embeddings.length > 0,
    })
  );
} else {
  console.log("\n[SKIP] bailian probes: missing key or BAILIAN_WORKSPACE_ID");
}

process.exit(results.every((result) => result.passed) ? 0 : 1);
