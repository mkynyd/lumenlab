import { describe, expect, it } from "vitest";
import { toolRegistry } from "../agent/tool-registry";
import { executeTool, hasToolHandler } from "../agent/tool-executor";
import "./registry";

describe("tool registry", () => {
  it("registers arxiv tools at L1 with network side effects", () => {
    for (const id of ["arxiv.search", "arxiv.read", "arxiv.fetch"]) {
      const tool = toolRegistry.require(id);
      expect(tool.riskLevel).toBe("L1");
      expect(tool.requiresNetwork).toBe(true);
      expect(tool.defaultApprovalMode).toBe("auto");
      expect(tool.hasExternalSideEffect).toBe(true);
    }
  });

  it("registers sciverse tools at L1 read-only network auto with handlers", () => {
    for (const id of ["sciverse.search", "sciverse.semantic_search", "sciverse.read"]) {
      const tool = toolRegistry.require(id);
      expect(tool.riskLevel).toBe("L1");
      expect(tool.isReadOnly).toBe(true);
      expect(tool.requiresNetwork).toBe(true);
      expect(tool.hasExternalSideEffect).toBe(true);
      expect(tool.defaultApprovalMode).toBe("auto");
      expect(tool.auditLevel).toBe("minimal");
      expect(hasToolHandler(id)).toBe(true);
    }
  });

  it("sciverse handlers fail closed when SCIVERSE_API_TOKEN is missing", async () => {
    const saved = process.env.SCIVERSE_API_TOKEN;
    delete process.env.SCIVERSE_API_TOKEN;
    try {
      for (const id of ["sciverse.search", "sciverse.semantic_search", "sciverse.read"]) {
        const result = await executeTool(
          id,
          { userId: "user-1", conversationId: "conversation-1" },
          { query: "q", docId: "d" }
        );
        expect(result.ok).toBe(true);
        expect(result.result).toMatchObject({ error: "SCIVERSE_NOT_CONFIGURED" });
      }
    } finally {
      if (saved !== undefined) process.env.SCIVERSE_API_TOKEN = saved;
    }
  });

  it("registers reference tools with mixed risk levels", () => {
    expect(toolRegistry.require("reference.add").riskLevel).toBe("L2");
    expect(toolRegistry.require("reference.list").riskLevel).toBe("L1");
    expect(toolRegistry.require("reference.attach").riskLevel).toBe("L2");
    expect(toolRegistry.require("reference.format").riskLevel).toBe("L1");
    expect(toolRegistry.require("reference.add").defaultApprovalMode).toBe(
      "auto"
    );
  });

  it("registers artifact.export_docx at L3 auto", () => {
    const tool = toolRegistry.require("artifact.export_docx");
    expect(tool.riskLevel).toBe("L3");
    expect(tool.defaultApprovalMode).toBe("auto");
    expect(tool.isReversible).toBe(true);
  });

  it("keeps existing tool risk levels intact", () => {
    expect(toolRegistry.require("project_files.delete").riskLevel).toBe("L3");
    expect(toolRegistry.require("artifact.save").riskLevel).toBe("L2");
    expect(toolRegistry.require("web.search").riskLevel).toBe("L1");
    expect(toolRegistry.require("project_files.list").riskLevel).toBe("L1");
  });

  it("lets project RAG use the server-side project context", () => {
    const schema = toolRegistry.require("project_rag.search").inputSchema;
    expect(schema.required).toEqual(["query"]);
  });

  it.each(["project_rag.search", "project_files.read", "project_files.list"])(
    "rejects %s outside the current project", async (id) => {
      const ctx = { userId: "u", conversationId: "c" };
      for (const projectId of [undefined, "current"]) {
        const result = await executeTool(id, { ...ctx, projectId }, { projectId: "other", query: "卷积" });
        expect(result).toMatchObject({ ok: false, errorMessage: "只能读取当前项目的资料" });
      }
    }
  );

  it("restricts file reads to the selection", async () => {
    const result = await executeTool("project_files.read", {
      userId: "u", conversationId: "c", projectId: "p", selectedFileIds: ["a"],
    }, { fileId: "b" });
    expect(result).toMatchObject({ ok: false, errorMessage: "只能读取选中的资料" });
  });

  it("does not register retired learning tools", () => {
    expect(toolRegistry.list().some(tool => tool.toolId.startsWith("learning."))).toBe(false);
  });
});
