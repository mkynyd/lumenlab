import { access, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";

// Next copies loaded .env files separately from outputFileTracingExcludes.
// Instrumentation also traces runtime-only inputs (uploads, template archives)
// even when all route traces exclude them. Work only on the generated package.
const root = path.join(await realpath("."), ".next", "standalone");
async function keepRuntimeFiles(directory, allowed) {
  const current = path.join(root, directory);
  if (await realpath(current) !== current) throw new Error("Unexpected standalone directory");
  for (const entry of await readdir(current)) {
    if (!allowed.includes(entry)) await rm(path.join(current, entry), { recursive: true, force: true });
  }
  const remaining = await readdir(current);
  if (remaining.some(entry => !allowed.includes(entry))) throw new Error("Unexpected standalone content");
}

await keepRuntimeFiles("", ["server.js", "package.json", "node_modules", ".next", "assets", "docs", "legal", "public"]);
await keepRuntimeFiles("assets", ["export"]);
await keepRuntimeFiles("docs", ["LumenLabDocs"]);
for (const file of [
  "server.js", ".next/server/instrumentation.js", "assets/export/reference.docx",
  "assets/export/NotoSansSC-Regular.ttf", "legal/privacy-policy.md", "legal/terms-of-service.md",
  "docs/LumenLabDocs/README.md", "node_modules/playwright-core/browsers.json",
]) {
  await access(path.join(root, file));
}
console.log("[standalone] checked runtime files, no local data or environment files");
