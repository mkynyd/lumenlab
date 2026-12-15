import { JSDOM } from "jsdom";

// Reuse a single XML parser. Fragments inherit the slide's namespace declarations.
let parser: DOMParser | undefined;
const namespaces = [
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
].join(" ");

const operators = new Map([
  ["∑", "\\sum"], ["∏", "\\prod"], ["∫", "\\int"], ["∬", "\\iint"],
  ["∭", "\\iiint"], ["∮", "\\oint"], ["⋃", "\\bigcup"], ["⋂", "\\bigcap"],
]);

/** Convert native Office math to readable equation text, keeping partial results explicit. */
export function readOmml(xml: string) {
  const issues = new Set<string>();
  function unknown(reason: string) {
    issues.add(reason);
    return `\\text{[未解析：${reason}]}`;
  }

  function render(node: Element, depth: number): string {
    if (depth > 96) return unknown("嵌套过深");
    const name = node.localName;
    if (name === "t") {
      return (node.textContent ?? "").replace(/[\uE000-\uF8FF]/gu,
        (char) => unknown("U+" + char.charCodeAt(0).toString(16).toUpperCase()));
    }
    const children = Array.from(node.children).filter(child => !child.localName.endsWith("Pr"));
    const renderChild = (child: Element) => render(child, depth + 1);
    const all = (tag: string) => children.filter(child => child.localName === tag).map(renderChild);
    const part = (tag: string) => {
      const child = children.find(item => item.localName === tag);
      return child ? renderChild(child).trim() : "";
    };
    const required = (tag: string) => part(tag) || unknown(`缺少 ${tag}`);
    const property = (key: string, fallback = "") => {
      const props = Array.from(node.children).find(child => child.localName === name + "Pr");
      const field = props && Array.from(props.children).find(child => child.localName === key);
      return field?.getAttribute("m:val") ?? field?.getAttribute("val") ?? fallback;
    };
    const hidden = (key: string) => /^(1|true|on)$/.test(property(key));
    switch (name) {
      case "r": case "oMath": case "e": case "num": case "den": case "lim":
      case "sub": case "sup": case "deg": case "fName":
        return children.map(renderChild).join("");
      case "f": {
        const type = property("type", "bar");
        const pair = `{${required("num")}}{${required("den")}}`;
        if (type === "noBar") return `\\genfrac{}{}{0pt}{}${pair}`;
        return ["bar", "lin", "skw"].includes(type) ? "\\frac" + pair : unknown("分式类型") + pair;
      }
      case "sSub": case "sSup": case "sSubSup": case "sPre": {
        const base = required("e");
        const sub = name === "sSup" ? "" : `_{${required("sub")}}`;
        const sup = name === "sSub" ? "" : `^{${required("sup")}}`;
        if (name === "sPre") return `{}${sub}${sup}${base}`;
        return (base.length > 1 ? `{${base}}` : base) + sub + sup;
      }
      case "rad": {
        const degree = hidden("degHide") ? "" : part("deg");
        return `\\sqrt${degree ? `[${degree}]` : ""}{${required("e")}}`;
      }
      case "limLow": case "limUpp": {
        const base = required("e");
        return `${base === "lim" ? "\\lim" : base}${name === "limLow" ? "_" : "^"}{${required("lim")}} `;
      }
      case "nary": {
        const char = property("chr", "∫");
        const lower = hidden("subHide") ? "" : part("sub");
        const upper = hidden("supHide") ? "" : part("sup");
        return (operators.get(char) ?? char) + (lower ? `_{${lower}}` : "") +
          (upper ? `^{${upper}}` : "") + " " + part("e");
      }
      case "d": {
        const delimiter = (char: string) => char.replace(/[{}]/g, "\\$&");
        return delimiter(property("begChr", "(")) + all("e").join(delimiter(property("sepChr", "|"))) +
          delimiter(property("endChr", ")"));
      }
      case "m": return "\\begin{matrix}" + all("mr").join(" \\\\ ") + "\\end{matrix}";
      case "mr": return all("e").join(" & ");
      case "eqArr": return "\\begin{gathered}" + all("e").join(" \\\\ ") + "\\end{gathered}";
      case "func": return required("fName") + " " + required("e");
      case "box": case "borderBox": return `{${required("e")}}`;
      case "bar": return `\\${property("pos", "bot") === "top" ? "overline" : "underline"}{${required("e")}}`;
      case "groupChr": case "acc": {
        const char = property("chr", name === "acc" ? "^" : "⏟");
        const base = part("e");
        if (!base && char === "⃗") return "\\rightarrow ";
        const command = new Map([
          ["⃗", "vec"], ["^", "hat"], ["̂", "hat"], ["̃", "tilde"], ["̇", "dot"], ["̈", "ddot"],
          ["⏟", "underbrace"], ["⏞", "overbrace"],
        ]).get(char);
        return (command ? "\\" + command : unknown(name) + char) + "{" + (base || unknown("缺少 e")) + "}";
      }
      default: return unknown(name) + children.map(renderChild).join("");
    }
  }

  let content: string;
  try {
    if (!parser) {
      const { DOMParser } = new JSDOM().window;
      parser = new DOMParser();
    }
    const doc = parser.parseFromString(`<root ${namespaces}>${xml}</root>`, "application/xml");
    const root = doc.documentElement.firstElementChild;
    content = root?.localName === "oMath" ? render(root, 0).trim() : unknown("OMML");
  } catch {
    content = unknown("OMML");
  }
  return { content: content || unknown("空公式"), issues: [...issues] };
}
