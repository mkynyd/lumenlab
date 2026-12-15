import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runProcess } from "@/lib/artifacts/runtime/process";
import { BackfillSkip } from "./document-structure-backfill-parser";

function compact(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function overlap(a: string, b: string) {
  if (a.length < 10) return Number(a === b);
  const samples = Math.min(64, Math.floor(a.length / 5));
  let matches = 0;
  for (let i = 0; i < samples; i++) {
    const start = Math.round(i * (a.length - 5) / (samples - 1));
    if (b.includes(a.slice(start, start + 5))) matches++;
  }
  return matches / samples;
}

// Qiniu's content ETag includes the block boundary and a one-byte size class.
// This verifies the signed download, not the historical text or its fingerprint.
export function matchesQiniuETag(data: Buffer, etag: string | null) {
  const step = 4 * 1024 * 1024;
  const hashes: Buffer[] = [];
  for (let i = 0; i < data.length; i += step) {
    hashes.push(createHash("sha1").update(data.subarray(i, i + step)).digest());
  }
  if (!hashes.length) return false;
  const hash = hashes.length === 1 ? hashes[0] : createHash("sha1").update(Buffer.concat(hashes)).digest();
  const expected = Buffer.concat([Buffer.from([hashes.length === 1 ? 0x16 : 0x96]), hash]).toString("base64url");
  return etag === expected || etag === '"' + expected + '"';
}

async function independentPages(data: Buffer, sourceSha256: string) {
  if (process.platform !== "linux") throw new BackfillSkip("sandbox_unavailable");
  const dir = await mkdtemp(join(tmpdir(), "backfill-verify-"));
  try {
    const input = join(dir, "source.pdf");
    await writeFile(input, data, { mode: 0o400 });
    if (createHash("sha256").update(await readFile(input)).digest("hex") !== sourceSha256) {
      throw new BackfillSkip("input_hash_mismatch");
    }
    const result = await runProcess({
      cwd: dir, command: "/usr/bin/pdftotext", isolate: true, timeoutMs: 45_000,
      // Compare PDF content-stream order. Poppler's default geometric
      // reordering can interleave columns that PDF.js reports separately.
      args: ["-raw", "-enc", "UTF-8", "source.pdf", "output.txt"],
    });
    if (result.code !== 0 || result.timedOut) throw new BackfillSkip("verification_unavailable");
    const pages = (await readFile(join(dir, "output.txt"), "utf8")).split("\f");
    if (pages.at(-1) === "") pages.pop();
    return pages;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function verifyPageAgreement(primary: string[], secondary: string[]) {
  if (!primary.length || primary.length !== secondary.length) throw new BackfillSkip("page_count_mismatch");
  let readable = 0;
  for (const [i, text] of primary.entries()) {
    const a = compact(text), b = compact(secondary[i]);
    if (!a && !b) continue;
    if (!a || !b || Math.min(a.length, b.length) < 0.8 * Math.max(a.length, b.length) ||
        overlap(a, b) < 0.8 || overlap(b, a) < 0.8) throw new BackfillSkip("page_content_mismatch");
    readable++;
  }
  if (readable < primary.length * 0.9) throw new BackfillSkip("insufficient_readable_pages");
}

export async function validateBackfillQuality(input: {
  old: string; pages: string[]; extension: string; warnings: Set<string>;
  verify?: { data: Buffer; etag: string | null; sha256: string; fingerprintValid: boolean };
}) {
  const { old, pages, warnings, verify } = input;
  const text = pages.join("\n");
  const extracted = compact(text);
  let previous = compact(old);
  if (!extracted || text.length > 5_100_000 || text.includes("\0") ||
      (text.match(/\uFFFD/g)?.length ?? 0) > text.length * 0.01) throw new BackfillSkip("low_quality");

  if (input.extension === ".pptx" && extracted.length < previous.length * 0.5) {
    // Old Markdown stored long generated asset paths. Keep all captions, OCR,
    // formula text and links other than image destinations in the comparison.
    const visible = compact(old.replace(/!\[([^\]\n]*)\]\([^()\n]+\)/g, "$1"));
    if (visible.length < 40 || extracted.length < visible.length * 0.5 ||
        overlap(visible, extracted) < 0.5 || overlap(extracted, visible) < 0.5) throw new BackfillSkip("low_quality");
    warnings.add("image_paths_excluded");
    previous = visible;
  }
  if (extracted.length < previous.length * 0.5) throw new BackfillSkip("low_quality");
  if (previous.length < 40) return;
  const matched = overlap(previous, extracted);
  if (matched < 0.2) {
    // Earlier uploads sometimes contain only a model's refusal/summary. A
    // second, independent text layer is required even when this is opted in.
    if (!verify || input.extension !== ".pdf" || pages.length < 20 || previous.length > 1000 ||
        extracted.length < 30 * previous.length ||
        !/无法|不能|失败|未能|未提供|未解析|未识别|超出|超限|不支持|暂不|过大|限制|没有|不足|扫描|乱码|截断|不完整|部分内容|请上传|重新上传/.test(old) ||
        !/助手|用户|抱歉|回答|作为|你的|您|请问|能够|可以|需要|我将|我是|我会/.test(old)) {
      throw new BackfillSkip("content_mismatch");
    }
    if (!verify.fingerprintValid) throw new BackfillSkip("legacy_fingerprint_mismatch");
    if (!matchesQiniuETag(verify.data, verify.etag)) throw new BackfillSkip("object_hash_mismatch");
    verifyPageAgreement(pages, await independentPages(verify.data, verify.sha256));
    warnings.add("legacy_text_unmatched_pdf_verified");
  } else if (matched < 0.75) warnings.add("partial_overlap");
}
