import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ragSearch } from "./project-rag";

afterAll(async () => {
  await prisma.$disconnect();
});

it("ranks all authorized documents before limiting, even with only legacy text", async () => {
  const owner = await prisma.user.create({ data: { passwordHash: "integration-only" } });
  try {
    const createProject = () => prisma.project.create({ data: { userId: owner.id, name: "检索测试" } });
    const project = await createProject();
    const other = await createProject();
    const file = (n: number, projectId = project.id) => ({
      id: randomUUID(),
      projectId,
      userId: owner.id,
      filename: n + ".txt",
      originalName: n + ".txt",
      storagePath: "integration/" + n,
      size: 1000,
      mimeType: "text/plain",
      status: n === 191 ? "partial" : "parsed",
      textContent: "卷积".repeat(500) + (n === 51 || n === 100 || n === 191 ? " 末页 CODE_" + n : ""),
    });
    const files = Array.from({ length: 191 }, (_, i) => file(i + 1));
    await prisma.fileAsset.createMany({
      data: [...files, file(191, other.id), { ...file(191), status: "failed" }],
    });

    for (const n of [51, 100, 191]) {
      const query = "code_" + n;
      const hit = { fileId: files[n - 1].id, snippet: expect.stringContaining("CODE_" + n) };
      expect(await ragSearch(owner.id, project.id, query)).toMatchObject({ totalMatched: 1, hits: [hit] });
      expect(await ragSearch(owner.id, project.id, "卷积 " + query, 1)).toMatchObject({
        totalMatched: 191,
        hits: [hit],
      });
    }

    const before = await ragSearch(owner.id, project.id, "卷积", 999);
    expect(before.hits).toHaveLength(10);
    await prisma.fileAsset.deleteMany({ where: { projectId: project.id, userId: owner.id } });
    await prisma.fileAsset.createMany({ data: [...files].reverse() });
    expect(await ragSearch(owner.id, project.id, "卷积", 999)).toEqual(before);

    const selected = [files[0].id];
    expect(await ragSearch(owner.id, project.id, "code_191", 5, selected)).toMatchObject({ hits: [] });
    expect(await ragSearch(owner.id, project.id, "总结资料", 5, selected)).toMatchObject({
      fallback: "representative_project_material",
      hits: [{ fileId: selected[0] }],
    });
    expect(await ragSearch(randomUUID(), project.id, "卷积")).toMatchObject({ hits: [] });
    expect(await ragSearch(owner.id, project.id, "CODEX191")).toMatchObject({ hits: [] });

    const enhanced = {
      ...file(200), status: "parsed_partial", enhancementStatus: "enhanced",
      textContent: "原版正弦", enhancedContent: "订正余弦",
    };
    await prisma.fileAsset.createMany({
      data: [
        enhanced,
        { ...enhanced, id: randomUUID(), textContent: null, enhancedContent: "仅增强文本" },
        { ...file(201), enhancementStatus: "enhanced", enhancedContent: "　\n\t", textContent: "空白回退" },
        { ...file(202), enhancementStatus: "stale", enhancedContent: "过期版本", textContent: "普通正文" },
        { ...file(203), textContent: null },
      ],
    });
    for (const query of ["订正余弦", "仅增强文本", "空白回退", "普通正文"]) {
      expect(await ragSearch(owner.id, project.id, query)).toMatchObject({
        totalMatched: 1, hits: [{ snippet: query }],
      });
    }
    for (const query of ["原版正弦", "过期版本"]) {
      expect(await ragSearch(owner.id, project.id, query)).toMatchObject({ hits: [] });
    }
    expect(await ragSearch(owner.id, project.id, "总结资料", 5, [enhanced.id])).toMatchObject({
      fallback: "representative_project_material", hits: [{ snippet: "订正余弦" }],
    });
  } finally {
    await prisma.user.delete({ where: { id: owner.id } });
  }
});
