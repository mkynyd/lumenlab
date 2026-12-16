import { describe, expect, it } from "vitest";
import type { ProjectFile } from "@/lib/api/types";
import { importFileLabel, importSummary, materialScope, pageProgress } from "./import-status";

const file = (id: string, status: string, jobStatus: string = status, metadata?: Record<string, unknown>): ProjectFile => ({
  id, status, parseJob: { status: jobStatus, stage: "parse_layout" },
  filename: id, originalName: id, mimeType: "application/pdf", size: 4, createdAt: "2026-12-16T00:00:00Z",
  processingMetadata: metadata,
});

describe("项目和导入列表共用文件状态", () => {
  it("按真实状态计算可读范围，已选择但失效的文件不被其他文件替代", () => {
    const files = [file("a", "parsed"), file("b", "partial"), file("c", "parsed_partial"),
      file("d", "paused"), file("e", "parsing", "stopping"), file("f", "failed")];
    expect(importSummary(files)).toEqual({ total: 6, paused: 1, done: 3, failed: 1, running: true, stopping: true });
    expect(materialScope(files, new Set())).toEqual({ total: 6, ready: files.slice(0, 3) });
    expect(materialScope(files, new Set(["c", "d", "deleted"]))).toEqual({ total: 3, ready: [files[2]] });
    expect(files.map(importFileLabel)).toEqual(["已导入", "部分可读", "部分可读", "已暂停", "正在停止", "失败"]);
  });
  it.each([null, undefined, 0, Number.NaN, 9.8, "100", 2])("总数 %s 不可靠时只显示页数", total => {
    expect(pageProgress(file("a", "parsing", "running", { current: 10, total }))).toEqual({ current: 10, total: null });
  });
  it("不使用过期进度，队列、暂停、完成和失败都停止显示解析进度", () => {
    const meta = { current: 9, total: 10 };
    const running = file("a", "parsing", "running", meta);
    expect(pageProgress(running)).toEqual(meta);
    expect(pageProgress(file("a", "parsing", "pending", meta))).toBeNull();
    expect(pageProgress(file("a", "parsing", "running", { current: -1 }))).toBeNull();
    for (const status of ["paused", "failed", "parsed"]) expect(pageProgress({ ...running, status })).toBeNull();
  });
  it("区分正文搜索和图片读取", () => {
    const ready = file("a", "parsed", "completed", { embeddingStatus: "partial" });
    expect(importFileLabel(ready)).toBe("正文可搜");
    const original = file("v", "stored");
    expect(importFileLabel(original)).toBe("仅原件");
    expect(materialScope([ready, original], new Set()).ready).toEqual([ready]);
    expect(importFileLabel(file("img", "partial", "completed", { originalOnly: true }))).toBe("原图可用");
    expect(importFileLabel({ ...ready, mimeType: "image/png" })).toBe("原图可用");
  });
});
