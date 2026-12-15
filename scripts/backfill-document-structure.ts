import { parseArgs } from "node:util";
import { prisma } from "../src/lib/db";
import { runDocumentStructureBackfill } from "../src/lib/files/document-structure-backfill";

async function main() {
  const { values } = parseArgs({ options: {
    "verify-legacy-pdf": { type: "boolean" },
    preview: { type: "boolean" }, apply: { type: "boolean" }, rollback: { type: "boolean" },
    limit: { type: "string" }, batch: { type: "string" },
    "project-id": { type: "string" }, "file-id": { type: "string" },
  } });
  if ([values.preview, values.apply, values.rollback].filter(Boolean).length > 1 ||
      ((values.apply || values.rollback) && !values.limit) ||
      (values.limit !== undefined && !/^[1-9]\d{0,2}$/.test(values.limit)) ||
      !process.env.DATABASE_URL) throw new Error("invalid configuration");
  const report = await runDocumentStructureBackfill({
    mode: values.preview ? "preview" : values.apply ? "apply" : values.rollback ? "rollback" : "inventory",
    verifyLegacyPdf: values["verify-legacy-pdf"],
    limit: Number(values.limit ?? 20), batch: values.batch, projectId: values["project-id"], fileId: values["file-id"],
  });
  console.log(JSON.stringify(report));
  if (report.counts.failed || report.counts.skipped) process.exitCode = 2;
}

main().catch(() => {
  console.error("回填未完成。检查数据库连接与参数 [--preview | --apply --batch NAME | --rollback --batch NAME] --limit 1..100 [--verify-legacy-pdf] [--project-id ID] [--file-id ID]");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
