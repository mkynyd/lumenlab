// @vitest-environment node
import JSZip from "jszip";
import PDFDocument from "pdfkit";
import { describe, expect, it, vi } from "vitest";
import * as pdfReader from "./document-structure-backfill-pdf";
import { matchesQiniuETag, validateBackfillQuality, verifyPageAgreement } from "./document-structure-backfill-quality";
import { parseBackfillOriginal } from "./document-structure-backfill-parser";
import { runDocumentStructureBackfill } from "./document-structure-backfill";

describe("offline structure recovery", () => {
  it("keeps actual PDF numbers even when a page has no text", async () => {
    const pdf = new PDFDocument();
    const data: Buffer[] = [];
    pdf.on("data", chunk => data.push(chunk));
    const done = new Promise<void>(resolve => pdf.on("end", resolve));
    pdf.text("First page").addPage().addPage().text("Last page").end();
    await done;
    const result = await parseBackfillOriginal(Buffer.concat(data), ".pdf");
    expect(result.pages).toBe(3);
    expect(result.blocks).toMatchObject([
      { pageNumber: 1, content: "First page" }, { pageNumber: 3, content: "Last page" },
    ]);
  });

  it("uses presentation order, ignores orphan slides and rejects unverified order", async () => {
    const zip = new JSZip();
    for (const n of [1, 2, 4]) {
      zip.file("ppt/slides/slide" + n + ".xml", "<a:p><a:t>内容" + n + "</a:t></a:p>");
    }
    const parse = async () => parseBackfillOriginal(await zip.generateAsync({ type: "nodebuffer" }), ".pptx");
    await expect(parse()).rejects.toThrow("slide_order_unknown");
    zip.file("ppt/presentation.xml", '<p:sldId id="12" r:id="r2"/><p:sldId r:id="r1"/>');
    zip.file("ppt/_rels/presentation.xml.rels",
      '<Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Target="slides/slide4.xml" Id="r2"/>');
    const result = await parse();
    expect(result.pages).toBe(2);
    expect(result.blocks).toMatchObject([
      { pageNumber: 1, slideNumber: 1, content: "内容4" }, { pageNumber: 2, slideNumber: 2, content: "内容1" },
    ]);
  });

  it("keeps Word sections, tables and OMML unpaginated even across manual breaks", async () => {
    const zip = new JSZip();
    zip.file("word/document.xml", '<w:body><w:p><w:pStyle w:val="Heading2"/><w:t>标题</w:t><w:br w:type="page"/></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:t>数据</w:t></w:p></w:tc></w:tr></w:tbl>' +
      '<w:p><m:oMath><m:r><m:t>α</m:t></m:r></m:oMath></w:p></w:body>');
    const result = await parseBackfillOriginal(await zip.generateAsync({ type: "nodebuffer" }), ".docx");
    expect(result.pages).toBe(0);
    expect(result.blocks).toMatchObject([
      { type: "heading", pageNumber: 0, level: 2 }, { type: "table", pageNumber: 0, caption: undefined },
      { type: "formula", pageNumber: 0, content: expect.stringContaining("α") },
    ]);
  });

  it("requires an explicit safe batch and a bounded scope before connecting", async () => {
    for (const options of [
      { mode: "apply", limit: 10 }, { mode: "rollback", limit: 10, batch: "../" },
      { mode: "apply", batch: "x", limit: 101 }, { mode: "apply", limit: 1, batch: "x", projectId: "" },
    ] as const) await expect(runDocumentStructureBackfill(options)).rejects.toThrow("invalid backfill options");
  });
});

describe("legacy quality guard", () => {
  it("replaces PDF NULs before storage without allowing a corrupt text layer", async () => {
    const text = "PDF page ".repeat(25);
    const reader = vi.spyOn(pdfReader, "extractOfflinePdfPages").mockResolvedValueOnce([text + "\0"]);
    try {
      const { blocks, warnings } = await parseBackfillOriginal(Buffer.from("%PDF"), ".pdf");
      expect(warnings.has("nul_replaced")).toBe(true);
      expect(blocks).toMatchObject([{ content: text + "\uFFFD" }]);
      await expect(validateBackfillQuality({
        old: text, pages: [text + "\uFFFD"], extension: ".pdf", warnings,
      })).resolves.toBeUndefined();
      await expect(validateBackfillQuality({
        old: text, pages: [text + "\uFFFD".repeat(4)], extension: ".pdf", warnings,
      })).rejects.toThrow("low_quality");
    } finally {
      reader.mockRestore();
    }
  });

  it("excludes only image destinations and checks PPTX text in both directions", async () => {
    const visible = "这是第一个主题的课堂讲义和补充材料。".repeat(6);
    const old = visible + "![图例](images/" + "d".repeat(600) + ".jpg)";
    const warnings = new Set<string>();
    const check = (page: string, body = old) => validateBackfillQuality({
      old: body, extension: ".pptx", pages: [page], warnings,
    });
    await check(visible);
    expect(warnings.has("image_paths_excluded")).toBe(true);
    await expect(check("错误".repeat(60))).rejects.toThrow("low_quality");
    await expect(check(visible, old.replace("图例", "图例".repeat(300)))).rejects.toThrow("low_quality");
    await expect(check(visible, old.replace("!", ""))).rejects.toThrow("low_quality");
    await expect(check(visible + "多余".repeat(100))).rejects.toThrow("low_quality");
  });

  it("requires a matching Qiniu object and historical text fingerprint for opted-in checks", async () => {
    const data = Buffer.from("hello");
    const etag = '"Fqr0xh3cxeii2r7eDztILNmuqUNN"';
    expect(matchesQiniuETag(data, etag)).toBe(true);
    expect(matchesQiniuETag(Buffer.from("other"), etag)).toBe(false);
    const input = {
      old: "抱歉，文件过大，无法回答用户问题。".repeat(5),
      extension: ".pdf", pages: Array(30).fill("课件内容".repeat(50)), warnings: new Set<string>(),
    };
    await expect(validateBackfillQuality(input)).rejects.toThrow("content_mismatch");
    const verify = { data, sha256: "bad", etag, fingerprintValid: false };
    await expect(validateBackfillQuality({ ...input, verify })).rejects.toThrow("legacy_fingerprint_mismatch");
    await expect(validateBackfillQuality({
      ...input, verify: { ...verify, etag: null, fingerprintValid: true },
    })).rejects.toThrow("object_hash_mismatch");
    await expect(validateBackfillQuality({
      ...input, old: "普通正文".repeat(20), verify,
    })).rejects.toThrow("content_mismatch");
  });

  it("rejects page loss, reordered content, asymmetric additions or shared blank output", () => {
    const a = "第一课".repeat(30), b = "第二课".repeat(30);
    expect(() => verifyPageAgreement([a,b], [a,b])).not.toThrow();
    expect(() => verifyPageAgreement([a,b], [a])).toThrow("page_count_mismatch");
    expect(() => verifyPageAgreement([a,b], [b,a])).toThrow("page_content_mismatch");
    expect(() => verifyPageAgreement([a,b], [a,a + b])).toThrow("page_content_mismatch");
    expect(() => verifyPageAgreement([a,""], [a,""])).toThrow("insufficient_readable_pages");
  });
});
