// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveProjectMediaContext,
  MAX_PROJECT_IMAGES_BYTES,
  MAX_SELECTED_PROJECT_IMAGES,
} from "./media-context";
import { prisma } from "@/lib/db";
import * as storage from "@/lib/storage/object-storage";

vi.mock("@/lib/db", () => ({
  prisma: {
    fileAsset: {
      findMany: vi.fn(),
    },
  },
}));
vi.mock("@/lib/storage/object-storage", () => ({
  readStoredObject: vi.fn(),
}));

function asset(id: string, name: string, size = 1024) {
  return {
    id,
    originalName: name,
    size,
    mimeType: "image/png",
    storageProvider: "local",
    storagePath: `files/${id}.png`,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(storage.readStoredObject).mockResolvedValue(
    Buffer.alloc(1024, "png")
  );
});

describe("resolveProjectMediaContext", () => {
  it("only loads the uniquely named diagram, even in small projects", async () => {
    const request = {
      userId: "u", projectId: "p", selectedFiles: [], includeProjectImages: true, wholeCorpus: false,
      prompt: "请解 01-直流电路.PNG，方向是什么？",
    };
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([
      asset("b", "02-三相电路.png"), asset("a", "01-直流电路.png"),
    ] as never);
    const result = await resolveProjectMediaContext(request);
    expect(result.namedImage).toBe("01-直流电路.png");
    expect(result.sources.map(s => s.fileId)).toEqual(["a"]);
    const missing = await resolveProjectMediaContext({ ...request, prompt: "求 03-直流电路.png 中的电流" });
    expect(missing.attachments).toEqual([]);
    expect(missing.namedImage).toBeUndefined();
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([asset("a", "1.png")] as never);
    for (const name of ["11.png", "backup-1.png", "作业1.png", "1.png 和 2.png"]) {
      const miss = await resolveProjectMediaContext({ ...request, prompt: `求 ${name} 中电流` });
      expect(miss.namedImage).toBeUndefined();
      expect(miss.attachments).toEqual([]);
      expect(miss.coverageNote).toContain("不能用其他图片代替");
    }
    expect((await resolveProjectMediaContext({ ...request, prompt: "请看「1.PNG」" })).namedImage).toBe("1.png");
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([
      asset("a", "01-直流电路.png"), asset("b", "01-直流电路.png"),
    ] as never);
    expect((await resolveProjectMediaContext(request)).namedImage).toBeUndefined();
  });

  it("无条件携带选中的项目图片（归属校验条件随查询下发）", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([
      asset("f1", "函数图像.png"),
      asset("f2", "实验照片.png"),
    ] as never);

    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: [
        { id: "f1", originalName: "函数图像.png", mimeType: "image/png" },
        { id: "f2", originalName: "实验照片.png", mimeType: "image/png" },
      ],
      prompt: "解释这两张图",
      includeProjectImages: false,
      wholeCorpus: false,
    });

    expect(result.attachments.map((a) => a.name)).toEqual([
      "函数图像.png",
      "实验照片.png",
    ]);
    expect(result.coverageNote).toContain("选中的 2 张");
    expect(prisma.fileAsset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "u1",
          projectId: "p1",
          mimeType: { startsWith: "image/" },
        }),
      })
    );
  });

  it("选中图片超出上限时只带前 N 张并说明截断", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockImplementation((args) => {
      const ids = (args?.where as { id: { in: string[] } }).id.in;
      return Promise.resolve(ids.map((id) => asset(id, `${id}.png`))) as never;
    });
    const selected = Array.from({ length: MAX_SELECTED_PROJECT_IMAGES + 2 }, (_, i) => ({
      id: `f${i}`,
      originalName: `f${i}.png`,
      mimeType: "image/png",
    }));

    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: selected,
      prompt: "看图",
      includeProjectImages: false,
      wholeCorpus: false,
    });

    expect(result.attachments).toHaveLength(MAX_SELECTED_PROJECT_IMAGES);
    expect(result.sources.map(source => source.fileId)).toEqual(
      selected.slice(0, MAX_SELECTED_PROJECT_IMAGES).map(file => file.id)
    );
    expect(result.coverageNote).toContain("未随本次请求携带");
  });

  it.each([false, true])("只选文字时不自动带入项目图片，整库任务 %s", async (wholeCorpus) => {
    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: [{ id: "text", originalName: "笔记.md", mimeType: "text/markdown" }],
      prompt: "整理全部课件",
      includeProjectImages: true,
      wholeCorpus,
    });
    expect(result).toEqual({ attachments: [], sources: [], coverageNote: null });
    expect(prisma.fileAsset.findMany).not.toHaveBeenCalled();
    expect(storage.readStoredObject).not.toHaveBeenCalled();
  });

  it("同名图片按选择顺序绑定 ID，跳过失效、读取失败和超预算项", async () => {
    const images = ["missing", "bad", "ok", "large", "ok2"].map(id => asset(id, "图.png"));
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue(images.slice(1).reverse() as never);
    vi.mocked(storage.readStoredObject).mockImplementation(async ({ key }) => {
      if (key === "files/bad.png") throw new Error("not found");
      if (key === "files/large.png") return Buffer.alloc(MAX_PROJECT_IMAGES_BYTES);
      return Buffer.from(key);
    });
    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: images,
      prompt: "比较选中图片",
      includeProjectImages: true,
      wholeCorpus: true,
    });
    expect(result.sources).toEqual([
      { type: "project_file", fileId: "ok", title: "图.png" },
      { type: "project_file", fileId: "ok2", title: "图.png" },
    ]);
    expect(result.attachments.map(a => a.data.toString())).toEqual(["files/ok.png", "files/ok2.png"]);
    expect(result.coverageNote).toContain("以下 3 张");
  });

  it("未选文件且无需项目资料时不携带任何图片", async () => {
    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: [],
      prompt: "你好",
      includeProjectImages: false,
      wholeCorpus: false,
    });
    expect(result.attachments).toHaveLength(0);
    expect(prisma.fileAsset.findMany).not.toHaveBeenCalled();
  });

  it("自动候选按文件名/描述匹配，超限不静默全带", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([
      asset("f1", "细胞结构图.png"),
      asset("f2", "实验流程图.png"),
      asset("f3", "成绩统计.png"),
      asset("f4", "课程大纲.png"),
      asset("f5", "随机笔记.png"),
    ] as never);

    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: [],
      prompt: "请讲解细胞结构图",
      includeProjectImages: true,
      wholeCorpus: false,
    });

    expect(result.attachments.map((a) => a.name)).toEqual(["细胞结构图.png"]);
    expect(result.coverageNote).toContain("自动携带");
    expect(result.sources).toEqual([
      { type: "project_file", fileId: "f1", title: "细胞结构图.png" },
    ]);
  });

  it("整库快捷任务携带图片并显式说明覆盖范围", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([
      asset("f1", "a.png"),
      asset("f2", "b.png"),
      asset("f3", "c.png"),
    ] as never);

    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: [],
      prompt: "总结全部资料",
      includeProjectImages: false,
      wholeCorpus: true,
    });

    expect(result.attachments).toHaveLength(3);
    expect(result.coverageNote).toContain("自动携带了 3 张项目图片");
  });

  it("只使用聊天附件剩余的数量与字节预算", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([asset("a", "a.png"), asset("b", "b.png")] as never);
    const request = { userId: "u", projectId: "p", selectedFiles: [], prompt: "看图", includeProjectImages: true, wholeCorpus: true };
    expect((await resolveProjectMediaContext({ ...request, maxCount: 1 })).sources.map(s => s.fileId)).toEqual(["a"]);
    expect((await resolveProjectMediaContext({ ...request, maxBytes: 512 })).sources).toEqual([]);
  });

  it("单张读取失败不阻塞其余图片，并计入覆盖说明", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValue([
      asset("f1", "bad.png"),
      asset("f2", "good.png"),
    ] as never);
    vi.mocked(storage.readStoredObject).mockImplementation(async (input) => {
      if ((input as { key: string }).key.includes("f1")) {
        throw new Error("missing object");
      }
      return Buffer.alloc(1024, "png");
    });

    const result = await resolveProjectMediaContext({
      userId: "u1",
      projectId: "p1",
      selectedFiles: [
        { id: "f1", originalName: "bad.png", mimeType: "image/png" },
        { id: "f2", originalName: "good.png", mimeType: "image/png" },
      ],
      prompt: "看图",
      includeProjectImages: false,
      wholeCorpus: false,
    });

    expect(result.attachments.map((a) => a.name)).toEqual(["good.png"]);
    expect(result.coverageNote).toContain("bad.png");
  });
});
