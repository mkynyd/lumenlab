import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { loadPageExcerpts, samplePageExcerpts } from "./page-excerpts";

afterAll(async () => { await prisma.$disconnect(); });

it("scopes excerpts to the live parse, user and project, and bounds giant pages", async () => {
  const owner = await prisma.user.create({ data: { passwordHash: "integration-only" } });
  try {
    const project = await prisma.project.create({ data: { userId: owner.id, name: "课件" } });
    const current = randomUUID(), old = randomUUID();
    const file = await prisma.fileAsset.create({ data: {
      projectId: project.id, userId: owner.id, filename: "1.pdf", originalName: "1.pdf",
      storagePath: "integration/1.pdf", size: 1000, mimeType: "application/pdf", status: "partial",
      processingMetadata: { parseRunId: current }, enhancedContent: "　", enhancementStatus: "enhanced",
    } });
    for (const id of [old, current]) {
      await prisma.documentParseRun.create({ data: {
        id, userId: owner.id, fileAssetId: file.id, status: id === old ? "completed" : "partial",
      } });
    }
    await prisma.documentPage.createMany({ data: [
      { parseRunId: old, fileAssetId: file.id, pageNumber: 1, metadata: { rawText: "旧版" } },
      ...["未分页", "　", "新正文", "首" + "文".repeat(50000) + "末"].map((rawText, pageNumber) => ({
        parseRunId: current, fileAssetId: file.id, pageNumber, metadata: { rawText },
      })),
    ] });
    const scope = { userId: owner.id, projectId: project.id, files: [file] };
    const pages = (await loadPageExcerpts(scope)).get(file.id)!;
    expect(pages.map(p => p.pageNumber)).toEqual([2, 3]);
    expect(pages[0].text).toBe("新正文");
    expect(pages[1].text.length).toBe(4096);
    expect(pages[1].text).toMatch(/^首.*末$/);
    expect(samplePageExcerpts(pages, 10000).truncated).toBe(true);
    expect((await loadPageExcerpts({ ...scope, userId: randomUUID() })).size).toBe(0);
    expect((await loadPageExcerpts({ ...scope, projectId: randomUUID() })).size).toBe(0);
    expect((await loadPageExcerpts({ ...scope, files: [{ ...file, processingMetadata: { parseRunId: old } }] })).size).toBe(0);
    const otherRun = randomUUID();
    const other = await prisma.fileAsset.create({ data: {
      projectId: project.id, userId: owner.id, filename: "2.pdf", originalName: "2.pdf",
      storagePath: "integration/2.pdf", size: 10, mimeType: "application/pdf", status: "parsed",
      processingMetadata: { parseRunId: otherRun },
    } });
    await prisma.documentParseRun.create({ data: {
      id: otherRun, userId: owner.id, fileAssetId: other.id, status: "completed",
    } });
    await prisma.documentPage.createMany({ data: Array.from({ length: 2049 }, (_, i) => ({
      parseRunId: otherRun, fileAssetId: other.id, pageNumber: i + 1, metadata: { rawText: "正文" },
    })) });
    const mixed = await loadPageExcerpts({ ...scope, files: [other, file] });
    expect(mixed.get(file.id)).toHaveLength(2);
    expect(mixed.get(other.id)).toHaveLength(2046);
    expect(samplePageExcerpts(mixed.get(other.id)!, 100000).truncated).toBe(true);

    await prisma.documentParseRun.update({ where: { id: current }, data: { status: "failed" } });
    expect((await loadPageExcerpts(scope)).size).toBe(0);
  } finally {
    await prisma.user.delete({ where: { id: owner.id } });
  }
});
