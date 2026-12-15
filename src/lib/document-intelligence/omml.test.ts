import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { readOmml } from "./omml";
import { parsePptxToBlocks } from "./ooxml";
import { assembleDocumentPages } from "@/lib/files/document-pages";

const node = (name: string, body: string) => `<m:${name}>${body}</m:${name}>`;
const text = (value: string) => node("r", node("t", value));
const arg = (value: string) => node("e", text(value));
const equation = (value: string) => node("oMath", value);
const render = (value: string) => readOmml(equation(value));

describe("PPTX native equations", () => {
  it("keeps limits and nested fractions in readable slide text and preserves each source", async () => {
    const fraction = (num: string, den: string) => node("f", node("num", num) + node("den", den));
    const limit = node("limLow", arg("lim") + node("lim", text("s&#x2192;∞")));
    const initial = equation(text("f(0+)=") + limit + text("sF(s)"));
    const ratio = equation(limit + fraction(text("−2"), text("1+") + fraction(text("1"), text("s"))));
    const zip = new JSZip();
    zip.file("ppt/slides/slide1.xml", `<p:sld><a14:m>${initial}${ratio}</a14:m></p:sld>`);
    const result = await parsePptxToBlocks(await zip.generateAsync({ type: "nodebuffer" }));
    expect(result.warnings).toEqual([]);
    expect(result.blocks).toMatchObject([
      { source: "omml", content: "f(0+)=\\lim_{s→∞} sF(s)", mathml: initial, pageNumber: 1 },
      { source: "omml", content: "\\lim_{s→∞} \\frac{−2}{1+\\frac{1}{s}}", mathml: ratio, pageNumber: 1 },
    ]);
    expect(assembleDocumentPages(result.blocks)[0].rawText).toContain("\\frac{−2}{1+\\frac{1}{s}}");
  });

  it("retains powers, indices, roots and upper limits", () => {
    const term = node("sSubSup", arg("x") + node("sub", text("n")) + node("sup", text("2")));
    const root = node("rad", node("deg", text("3")) + node("e", term));
    expect(render(root)).toEqual({ content: "\\sqrt[3]{x_{n}^{2}}", issues: [] });
    expect(render(node("sSup", arg("e") + node("sup", text("−st")))).content).toBe("e^{−st}");
    expect(render(node("limUpp", arg("x") + node("lim", text("a")))).content).toBe("x^{a}");
  });

  it("keeps matrix rows, cells and open-ended delimiters", () => {
    const matrix = node("m", node("mr", arg("a") + arg("b")) + node("mr", arg("c") + arg("d")));
    const props = node("dPr", '<m:begChr m:val="{"/><m:endChr m:val=""/>');
    expect(render(node("d", props + node("e", matrix))).content)
      .toBe("\\{\\begin{matrix}a & b \\\\ c & d\\end{matrix}");
  });

  it("distinguishes summation, product and integration and respects hidden limits", () => {
    const op = (symbol: string, hidden = "") => node("nary",
      node("naryPr", `<m:chr m:val="${symbol}"/>` + hidden) +
      node("sub", text("0")) + node("sup", text("∞")) + arg("g(t)")
    );
    expect(render(op("∑")).content).toBe("\\sum_{0}^{∞} g(t)");
    expect(render(op("∏")).content).toBe("\\prod_{0}^{∞} g(t)");
    expect(render(op("∫", '<m:supHide m:val="1"/>')).content).toBe("\\int_{0} g(t)");
  });

  it("flags unknown structures, missing operands, private glyphs and invalid XML", async () => {
    const xml = equation(node("unrecognized", arg("x")) + node("f", node("num", text("1"))) + text("&#xEF08;"));
    const zip = new JSZip();
    zip.file("ppt/slides/slide1.xml", `<p:sld><a14:m>${xml}</a14:m></p:sld>`);
    const result = await parsePptxToBlocks(await zip.generateAsync({ type: "nodebuffer" }));
    expect(result.blocks[0]).toMatchObject({ mathml: xml, content: expect.stringContaining("未解析") });
    expect(result.warnings).toMatchObject([{ code: "omml_partial", pageNumber: 1 }]);
    expect(result.warnings[0].message).toMatch(/unrecognized.*缺少 den.*U\+EF08/);
    expect(readOmml("<m:oMath><m:r></m:oMath>").issues).toEqual(["OMML"]);
  });
});
