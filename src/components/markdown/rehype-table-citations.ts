import type { Element, ElementContent, Root } from "hast";
import { CELL_KEY, type TableLink } from "@/lib/files/table-citation";

const skip = new Set(["a", "pre", "code", "kbd", "samp", "script", "style", "math", "svg"]);
const blocks = new Set(["p", "li", "tr", "blockquote", "h1", "h2", "h3", "h4"]);

function blockText(node: Element) {
  const offsets = new Map<ElementContent, number>();
  let text = "";
  function visit(element: Element) {
    if (skip.has(element.tagName)) return;
    for (const child of element.children) {
      if (child.type === "element") visit(child);
      if (child.type === "text") {
        offsets.set(child, text.length);
        text += child.value + " ";
      }
    }
  }
  visit(node);
  return { text, offsets };
}

function mentionsRow(text: string, label: string) {
  const clean = label.toLowerCase().replace(/\s+/g, " ").trim();
  if (!clean) return false;
  const normalized = text.toLowerCase().replace(/\s+/g, " ");
  let index = normalized.indexOf(clean);
  while (index >= 0) {
    const left = normalized[index - 1] ?? "";
    const right = normalized[index + clean.length] ?? "";
    if (!(/[a-z0-9]/.test(left) && /^[a-z0-9]/.test(clean)) &&
        !(/[a-z0-9]/.test(right) && /[a-z0-9]$/.test(clean))) return true;
    index = normalized.indexOf(clean, index + 1);
  }
  return false;
}

function citation(cell: TableLink, text: string): Element {
  const label = `${cell.row} · ${cell.header} ${cell.value} ${cell.unit} · 查看${cell.title}第 ${cell.page} 页（新标签页）`;
  return {
    type: "element", tagName: "a",
    properties: {
      href: cell.href, title: label, ariaLabel: label, dataTableCell: cell.key,
      target: "_blank", rel: ["noopener", "noreferrer"],
      className: ["font-semibold", "underline", "decoration-dotted", "underline-offset-4"],
    },
    children: [{ type: "text", value: text }],
  };
}

/** Add only local, server-issued locators after sanitization. Never rewrite Markdown,
 * existing links, source examples, partial numbers or formulas. */
export function rehypeTableCitations(cells: readonly TableLink[]) {
  const trusted = cells.filter(cell =>
    CELL_KEY.test(cell.key) && /^\/files\/[a-zA-Z0-9_-]+\?page=[1-9]\d*&cell=[a-f0-9]{32}$/.test(cell.href) &&
    cell.href.endsWith(`?page=${cell.page}&cell=${cell.key}`));
  return () => (root: Root) => {
    if (!trusted.length) return;
    const linked = new Set<string>();
    function walk(node: Element, context?: ReturnType<typeof blockText>) {
      if (skip.has(node.tagName)) return;
      if (blocks.has(node.tagName)) context = blockText(node);
      node.children = node.children.flatMap((child): ElementContent[] => {
        if (child.type === "element") walk(child, context);
        if (child.type !== "text" || !context) return [child];
        let from = 0;
        const items: ElementContent[] = [];
        for (const match of child.value.matchAll(/(?<![a-zA-Z0-9.,+−-])[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?(?!\d|[.,]\d)/g)) {
          const value = match[0].replace("−", "-");
          const matching = trusted.filter(c => c.value === value && !linked.has(c.key));
          if (!matching.length) continue;
          const at = (context.offsets.get(child) ?? 0) + match.index;
          const before = context.text.slice(Math.max(0, at - 200), at).split(/[。；;！？\n]/).at(-1) ?? "";
          const after = context.text.slice(at + match[0].length, at + 200).split(/[。；;！？\n]/)[0];
          if (/^\s*(?:页|章|讲|行|列|题)/.test(after) || /第\s*$/.test(before)) continue;
          const candidates = matching.filter(c => mentionsRow(before + " " + after, c.row));
          if (candidates.length !== 1) continue;
          const cell = candidates[0];
          const unit = after.match(/^\s*([a-zA-Zμ%]+)/)?.[1];
          if (unit && unit !== cell.unit) continue;
          if (match.index > from) items.push({ type: "text", value: child.value.slice(from, match.index) });
          items.push(citation(cell, match[0]));
          from = match.index + match[0].length;
          linked.add(cell.key);
        }
        if (!from) return [child];
        if (from < child.value.length) items.push({ type: "text", value: child.value.slice(from) });
        return items;
      });
    }
    for (const child of root.children) if (child.type === "element") walk(child);
    // A formula, a code span or a tie may not allow an unambiguous inline
    // link. Keep the literal answer intact and expose the independent source.
    const fallback: ElementContent[] = [];
    for (const cell of trusted) {
      if (linked.has(cell.key)) continue;
      linked.add(cell.key);
      fallback.push({ type: "text", value: fallback.length ? " · " : "原表核对　" });
      fallback.push(citation(cell, `${cell.row} ${cell.value} ${cell.unit}（第 ${cell.page} 页）`));
    }
    if (fallback.length) root.children.push({
      type: "element", tagName: "p", properties: { className: ["text-sm", "break-words"] }, children: fallback,
    });
  };
}
