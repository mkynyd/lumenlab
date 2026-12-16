import { describe, expect, it } from "vitest";
import type { Element, ElementContent, Root } from "hast";
import { tableHref, type TableLink } from "@/lib/files/table-citation";
import { rehypeTableCitations } from "./rehype-table-citations";

const ref = { key: "a".repeat(32), page: 2 };
const cell = {
  ...ref, row: "LRU", value: "12.4", header: "平均访问时间", unit: "ns",
  title: "第四讲.pdf", href: tableHref("f-1", ref),
};
const text = (value: string): ElementContent => ({ type: "text", value });
const tag = (tagName: string, ...children: ElementContent[]): Element =>
  ({ type: "element", tagName, children, properties: {} });
function render(children: ElementContent[], cells: TableLink[] = [cell]) {
  const root: Root = { type: "root", children: [tag("p", ...children)] };
  rehypeTableCitations(cells)()(root);
  return root.children as Element[];
}

describe("表格数值引用", () => {
  it("links the matching number across emphasis and leaves page numbers unchanged", () => {
    const result = render([tag("strong", text("LRU")), text(" 最短，为 "), tag("strong", text("12.4")), text(" ns，第 2 页")]);
    expect(result).toHaveLength(1);
    const number = result[0].children[2] as Element;
    expect(number.children[0]).toMatchObject({
      tagName: "a", properties: { href: cell.href, ariaLabel: expect.stringContaining("LRU"), target: "_blank" },
      children: [text("12.4")],
    });
    const small = { ...cell, value: "2" };
    expect(render([text("LRU 在第 2 页。")], [small])).toHaveLength(2);
  });

  it.each(["LRU 的时间为 112.4 ns", "LRU 为 12.4 ms", "NotLRU 12.4 ns", "LRU 无数据。LFU 12.4 ns", "LRU 12.45 ns"])(
    "does not misattribute %s", sentence => {
      const [answer, fallback] = render([text(sentence)]);
      expect(answer.children).toEqual([text(sentence)]);
      expect(fallback.children[1]).toMatchObject({ tagName: "a", properties: { href: cell.href } });
    });
  it("preserves code, pre-existing links and math and refuses external locators", () => {
    const atoms = ["code", "pre", "a", "math"].map(name => tag(name, text("LRU 12.4 ns")));
    const expected = structuredClone(atoms);
    expect(render(atoms)[0].children).toEqual(expected);
    expect(render([text("LRU 12.4")], [{ ...cell, href: "https://example.invalid" }])).toEqual([tag("p", text("LRU 12.4"))]);
  });
  it("offers each tied row once without choosing one by order", () => {
    const other = { ...cell, row: "LFU", key: "b".repeat(32) };
    other.href = tableHref("f-1", other);
    const [answer, fallback] = render([text("LRU 和 LFU 均为 12.4 ns")], [cell, other]);
    expect(answer.children).toHaveLength(1);
    expect(fallback.children.filter(c => c.type === "element")).toHaveLength(2);
  });
});
