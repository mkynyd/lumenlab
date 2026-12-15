// @vitest-environment node

import AdmZip from "adm-zip";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ renderMermaidPng: vi.fn() }));

vi.mock("@/lib/export/mermaid-image", () => ({
  renderMermaidPng: mocks.renderMermaidPng,
}));

import {
  markdownToPandocDocx,
  protectTableMath,
  normalizeHtmlTablesForPandoc,
} from "@/lib/export/pandoc-docx";

describe("Pandoc DOCX exporter", () => {
  const onePixelPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  );

  beforeEach(() => {
    mocks.renderMermaidPng.mockResolvedValue(onePixelPng);
  });

  it("normalizes copied HTML tables into an actual Markdown table", () => {
    expect(
      normalizeHtmlTablesForPandoc(
        "<table><tr><th>名称</th><th>说明</th></tr><tr><td>Agent</td><td>执行任务</td></tr></table>"
      )
    ).toBe("| 名称 | 说明 |\n| --- | --- |\n| Agent | 执行任务 |");
  });

  it("keeps literal dollars, escaped separators and code out of table math", () => {
    const table = ["item | value", "--- | ---", "fee | $3 to $7",
      "code | `$|a|$`", "text | a\\|b", "math | $\\|x\\|$"].join("\n");
    const fence = ["~~~md", table, "x | $|x|$", "~~~"].join("\n");
    const content = [fence, "", "$|x|$", "", table, "x | $|x|$"].join("\n");
    expect(protectTableMath(content)).toBe(content.slice(0, -5) + "$\\|x\\|$");
  });

  it("retains absolute values and later columns as editable Word math in GFM tables", async () => {
    const buffer = await markdownToPandocDocx([
      "| 类型 | 方程 | 来源 |", "| --- | --- | --- |",
      "| 缩放 | $\\delta(at)=\\frac{1}{|a|}\\delta(t)$ | 末列甲 |",
      "| 收敛 | $0<|z|<1$ 和 $|x|$ | 末列乙 |",
    ].join("\n"), { editableTables: true });
    const xml = new AdmZip(buffer).readAsText("word/document.xml");
    expect(xml.match(/<m:oMath>/g)).toHaveLength(3);
    expect(xml).toContain("<m:f>");
    expect(xml).toContain("末列甲");
    expect(xml).toContain("末列乙");
    expect(xml).not.toContain("\\frac");
    expect(xml).not.toContain("$");
  });

  it("embeds LumenFlow diagrams as DOCX media", async () => {
    const buffer = await markdownToPandocDocx(`## 工作流

| 阶段 | 结果 |
| --- | --- |
| 导出 | 已完成 |

\`\`\`lumenflow
{"version":1,"title":"工作流","nodes":[{"id":"start","label":"开始"},{"id":"finish","label":"完成","tone":"primary"}],"edges":[["start","finish"]]}
\`\`\``);
    const entries = new AdmZip(buffer).getEntries().map((entry) => entry.entryName);

    expect(entries.some((entry) => entry.startsWith("word/media/"))).toBe(true);
    const contentTypes = new AdmZip(buffer)
      .readAsText("[Content_Types].xml");
    expect(contentTypes).toContain('Extension="png"');
    const documentXml = new AdmZip(buffer).readAsText("word/document.xml");
    expect(documentXml).not.toContain("<w:tbl>");
  }, 20_000);

  it("turns Mermaid source into local DOCX media instead of leaving source code", async () => {
    const buffer = await markdownToPandocDocx("```mermaid\nflowchart LR\n  A --> B\n```");

    expect(mocks.renderMermaidPng).toHaveBeenCalledWith("flowchart LR\n  A --> B");
    expect(
      new AdmZip(buffer)
        .getEntries()
        .some((entry) => entry.entryName.startsWith("word/media/"))
    ).toBe(true);
  });

  it("delivers editable tables and equations without embedding unmanaged resources", async () => {
    const buffer = await markdownToPandocDocx([
      "# 核验", "", "| 名称 | 数量 |", "| --- | --- |", "| LAB-ASTER-101 | 3 |",
      "", "$a^2+b^2=c^2$", "", "![外部图片][resource]", "",
      "[resource]: http://127.0.0.1:1/private",
    ].join("\n"), { editableTables: true });
    const zip = new AdmZip(buffer);
    const document = zip.readAsText("word/document.xml");
    expect(document).toContain("<w:tbl>");
    expect(document).toContain("<m:oMath>");
    expect(document).toContain("LAB-ASTER-101");
    expect(document).toContain("外部图片");
    expect(document).not.toContain("<w:drawing>");
    expect(zip.readAsText("word/_rels/document.xml.rels")).not.toContain("127.0.0.1");
  });
});
