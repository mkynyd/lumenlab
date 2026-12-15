// Counterexamples only. A line may state a constraint, not an identity.
// Keep math input out of executable code and reject unsupported syntax.
type Ratio = [number, number];
const invalid: Ratio = [0, 0];

function ratio(n: number, d: number): Ratio {
  if (!d || !Number.isSafeInteger(n) || !Number.isSafeInteger(d)) return invalid;
  let a = Math.abs(n);
  let b = Math.abs(d);
  while (b) [a, b] = [b, a % b];
  const divisor = d < 0 ? -a : a;
  return [n / divisor, d / divisor];
}

function combine([a, b]: Ratio, op: string, [c, d]: Ratio): Ratio {
  if (!b || !d) return invalid;
  if (op === "*") return ratio(a * c, b * d);
  if (op === "/") return ratio(a * d, b * c);
  if (!Number.isSafeInteger(a * d) || !Number.isSafeInteger(b * c)) return invalid;
  return ratio(a * d + (op === "+" ? b * c : -b * c), b * d);
}

const points = [2, 3, 5, 7];
function sample(letter: string, point: number) {
  return point + letter.charCodeAt(0) % 5;
}
type Samples = Ratio[];
type Term = { vars: string; values: Samples };
const singleLetter = /^[A-Za-z]$/;
const brackets = new Map([["(", ")"], ["{", "}"], ["[", "]"]]);

// A bounded recursive descent over rational arithmetic. Variables are single
// letters. Negative powers need braces. No functions, subscripts or calculus.
function parse(source: string, bindings: Map<string, Term>): Term | null {
  if (!source || source.length > 240) return null;
  const tokens = source.match(/\\[a-zA-Z]+|\d+(?:\.\d+)?|./gu) ?? [];
  if (!tokens.length || tokens.length > 128) return null;
  const vars = new Set<string>();
  const constant = (n: number, d = 1) => points.map(() => ratio(n, d));
  const binary = (l: Samples, op: string, r: Samples) =>
    l.map((v, i) => combine(v, op, r[i]));
  let pos = 0;
  const reject = () => { throw new SyntaxError(); };
  function atom(depth: number): Samples {
    if (depth > 12) return reject();
    const t = tokens[pos++];
    if (!t) return reject();
    const closing = brackets.get(t);
    if (closing) {
      const value = sum(depth + 1);
      if (tokens[pos++] !== closing) return reject();
      return value;
    }
    if (t === "\\frac") {
      if (tokens[pos] !== "{") return reject();
      const top = atom(depth + 1);
      if (tokens[pos] !== "{") return reject();
      return binary(top, "/", atom(depth + 1));
    }
    if (/^\d{1,7}(\.\d{1,6})?$/.test(t)) {
      return constant(Number(t.replace(".", "")), 10 ** (t.split(".")[1]?.length ?? 0));
    }
    if (!singleLetter.test(t)) return reject();
    const bound = bindings.get(t);
    if (bound) {
      for (const v of bound.vars) vars.add(v);
      return bound.values;
    }
    vars.add(t);
    return points.map(p => ratio(sample(t, p), 1));
  }
  function factor(depth: number): Samples {
    const base = atom(depth);
    if (tokens[pos] !== "^") return base;
    pos++;
    const braces = tokens[pos] === "{";
    if (braces) pos++;
    const negative = braces && tokens[pos] === "-";
    if (negative) pos++;
    const exponent = tokens[pos++];
    if (!/^[0-6]$/.test(exponent) || (braces && tokens[pos++] !== "}")) return reject();
    if (exponent === "0") return reject();
    let value = constant(1);
    for (let i = 0; i < Number(exponent); i++) value = binary(value, negative ? "/" : "*", base);
    return value;
  }
  function product(depth: number): Samples {
    let value = factor(depth);
    while (pos < tokens.length) {
      const op = tokens[pos];
      if (op === "/" || op === "*") pos++;
      else if (!singleLetter.test(op) && !brackets.has(op) && op !== "\\frac") break;
      value = binary(value, op === "/" ? "/" : "*", factor(depth));
    }
    return value;
  }
  function sum(depth: number): Samples {
    let value = constant(0);
    do {
      const op = tokens[pos];
      if (op === "+" || op === "-") pos++;
      value = binary(value, op === "-" ? "-" : "+", product(depth));
    } while (tokens[pos] === "+" || tokens[pos] === "-");
    return value;
  }
  try {
    const values = sum(0);
    if (pos !== tokens.length || vars.size > 3) return null;
    return { vars: [...vars].sort().join(""), values };
  } catch {
    return null;
  }
}

function witness(a: Term, b: Term): string | null {
  if (!a.vars || a.vars !== b.vars) return null;
  const different = points.filter((_, i) => {
    const [n, d] = a.values[i], [m, e] = b.values[i];
    return d && e && (n !== m || d !== e);
  });
  if (different.length < 2) return null;
  return [...a.vars].map(v => v + "=" + sample(v, different[0])).join("，");
}

// Only compare a pair of solved recurrences with one feedback term and
// one distinct input term. Matching names alone do not imply equivalence.
function recurrence(formula: string) {
  const text = formula.replace(/\\(?:left|right|cdot|times)\b|\\[,!;]|\s|\*/g, "")
    .replace(/−/g, "-").replace(/\[([nk](?:[+-]\d{1,2})?)\]/g, "($1)");
  const lhs = /^([A-Za-z])\(([nk])([+-]\d{1,2})?\)=(.+)$/.exec(text);
  if (!lhs) return null;
  const [, output, index, offset, rhs] = lhs;
  const term = /([+-]?)([A-Za-z]|\d{1,4}(?:\.\d{1,4})?)?([A-Za-z])\(([nk])([+-]\d{1,2})?\)/y;
  const terms = new Map<string, { coefficient: string; offset: number }>();
  for (let i = 0; i < 2; i++) {
    const m = term.exec(rhs);
    if (!m || m[4] !== index || (i && !m[1]) || terms.has(m[3])) return null;
    const coefficient = (m[1] === "-" ? "-" : "") + (m[2] ?? "1");
    terms.set(m[3], { coefficient, offset: Number(m[5] ?? 0) });
  }
  const feedback = terms.get(output);
  if (term.lastIndex !== rhs.length || !feedback) return null;
  terms.delete(output);
  const [[input, signal]] = terms;
  if (output === index || input === index || Number(feedback.coefficient) === 0 || Number(signal.coefficient) === 0) return null;
  if ([output, index, input].some(x => feedback.coefficient.includes(x) || signal.coefficient.includes(x))) return null;
  return { output, index, offset: Number(offset ?? 0), feedback, input, signal };
}

function shiftHint(line: string): string | null {
  if (line.length > 720 || line.split("=").length !== 3 ||
      /不.{0,5}等价|非等价|不等同|不一致|不同|不相同|分别举例|另[一例题]|各自|独立|反例|错误|不能|两例|两个例|两道/.test(line) ||
      (line.match(/例\s*\d/g)?.length ?? 0) > 1) return null;
  const equivalent = /等价|改写为|整体平移|整体移位|⇔|\\(?:Longleftrightarrow|Leftrightarrow|iff)\b/.test(line);
  if (!equivalent && !(line.includes("前向") && line.includes("后向") &&
      /同一|同题|例\s*\d|同例/.test(line))) return null;
  const formulas = Array.from(line.matchAll(/(\${1,2})([^$\n]{1,180})\1/g), m => m[2])
    .flatMap(f => f.split(/⇔|\\(?:Longleftrightarrow|Leftrightarrow|iff)\b/))
    .filter(f => f.includes("="));
  if (formulas.length !== 2) return null;
  const [a, b] = formulas.map(recurrence);
  if (!a || !b || a.output !== b.output || a.index !== b.index || a.input !== b.input ||
      a.feedback.coefficient !== b.feedback.coefficient || a.signal.coefficient !== b.signal.coefficient) return null;
  const shift = b.offset - a.offset;
  const inputShift = b.signal.offset - a.signal.offset;
  if (!shift || shift !== b.feedback.offset - a.feedback.offset || shift === inputShift) return null;
  return "若两式表示同一递推的整体移位，输出 " + a.output + " 两项下标变化均为 " +
    shift + "，输入 " + a.input + " 的下标变化为 " + inputShift + "。请核对输入取样时刻及两式是否等价。";
}

export function algebraReviewHints(line: string): string[] {
  if (line.length > 4096 || !line.includes("=")) return [];
  const bindings = new Map<string, Term>();
  const initial = new Map<string, string>();
  let checked = 0;
  const math = line.replace(/\\[()[\]]/g, "$");
  const shift = shiftHint(math);
  if (shift) return [shift];
  let last = 0;
  for (const match of math.matchAll(/(\${1,2})([^$\n]{1,640})\1/g)) {
    if (++checked > 24) break;
    if (/[；;]|例\s*\d/.test(math.slice(last, match.index))) {
      initial.clear();
      bindings.clear();
    }
    last = (match.index ?? 0) + match[0].length;
    const formula = match[2].replace(/\\(?:left|right)\b|\\[,!;]/g, "")
      .replace(/\\[dt]frac/g, "\\frac").replace(/\\(?:cdot|times)\b/g, "*")
      .replace(/\s/g, "").replace(/−/g, "-").split(/\\(?:Rightarrow|Longrightarrow|implies)/)[0];
    const init = /^([a-z]\(-?\d\))=(-?\d{1,7}(?:\.\d{1,6})?)$/.exec(formula);
    if (init) {
      initial.set(init[1], "(" + init[2] + ")");
      continue;
    }
    const parts = formula.replace(/[a-z]\(-?\d\)/g, key => initial.get(key) ?? "?").split("=");
    if (parts.length < 2 || parts.length > 5 || parts.some(p => !p)) continue;
    if (/[<>≈]|\\(?:approx|pm|le|ge|ne|sin|cos|log|sqrt|sum|int|lim|exp)/.test(formula)) continue;
    const definition = /^([A-Z])(?:\(([a-z])\))?$/.exec(parts[0]);
    if (definition) {
      bindings.delete(definition[1]);
      parts.shift();
    }
    const terms = parts.map(part => {
      const expanded = part.replace(/([A-Z])\(([a-z])\)/g, (_, name, arg) =>
        bindings.get(name)?.vars === arg ? name : "?");
      // Avoid interpreting x(n), u(t), etc. as products. Allow z(z−1).
      if (/([a-z])\((?!\1[+-])/.test(expanded)) return null;
      return parse(expanded, bindings);
    });
    if (definition && terms[0]?.vars.length === 1 &&
        (!definition[2] || terms[0].vars === definition[2]) && parts[0].includes("\\frac")) {
      bindings.set(definition[1], terms[0]);
    }
    // Only check chains and fraction decompositions, not general equations.
    if (!definition && parts.length === 2 &&
        !parts.every(p => p.includes("\\frac") || p.includes("/"))) continue;
    for (let i = 0; i < terms.length; i++) {
      const left = terms[i];
      if (!left) continue;
      for (let j = i + 1; j < terms.length; j++) {
        const right = terms[j];
        if (!right) continue;
        const at = witness(left, right);
        if (at) {
          return ["若为恒等变形，取 " + at + " 时 " + parts[i].slice(0, 72) +
            " 与 " + parts[j].slice(0, 72) + " 不等。请核实同一行定义、变量约束及代入步骤。"];
        }
      }
    }
  }
  return [];
}

const coefficient = /^[a-zA-Z](?:_\d{1,3})?$/;
const literal = /^([+-]?\d{1,7})(?:\/(\d{1,7}))?$/;

function normalizeSystem(text: string) {
  return text.replace(/\\(?:quad|qquad)\b/g, ",")
    .replace(/\\(?:cdot|times)\b/g, "*")
    .replace(/\\[,!;]|\s/g, "").replace(/−/g, "-")
    .replace(/_\{(\d{1,3})\}/g, "_$1")
    .replace(/\^\{([1-6])\}/g, "^$1")
    .replace(/\\[dt]?frac(?:\{(-?\d{1,7})\}|(\d))(?:\{(\d{1,7})\}|(\d))(?!\d)/g,
      (_, num, n, den, d) => (num ?? n) + "/" + (den ?? d));
}

function readNumber(text: string): Ratio | null {
  const m = literal.exec(text);
  if (!m) return null;
  const value = ratio(Number(m[1]), Number(m[2] ?? 1));
  return value[1] ? value : null;
}

type Monomial = { value: Ratio; name?: string; power: number };

// Restrict the blocking check to sums of constant multiples of single powers.
// No sampled values, free symbols, rounding, implicit functions or cancellation.
function polynomial(side: string): Monomial[] | null {
  if (!side || side.length > 160) return null;
  const terms: Monomial[] = [];
  const pattern = /([+-]?)(\d{1,7}(?:\/\d{1,7})?)?(\*?)([a-zA-Z](?:_\d{1,3})?)?(?:\^([1-6]))?/y;
  while (pattern.lastIndex < side.length) {
    const m = pattern.exec(side);
    if (!m || (terms.length && !m[1])) return null;
    const [, sign, number, times, name, power] = m;
    if ((!name && !number) || (times && (!name || !number)) || (power && !name)) return null;
    const value = readNumber(sign + (number ?? "1"));
    if (!value) return null;
    terms.push({ value, name, power: Number(power ?? 1) });
  }
  return terms;
}

// Exact elimination on a small coupled linear subsystem. Higher powers of
// previously determined variables are constants for the remaining system.
function fullRank(rows: Monomial[][], pending: Set<string>) {
  const basis = new Map<number, Ratio[]>();
  const columns = [...pending];
  for (const row of rows) {
    const open = row.filter(t => t.name && pending.has(t.name));
    if (open.some(t => t.power !== 1)) continue;
    let vector = columns.map(name => open.reduce<Ratio>((sum, t) =>
      t.name === name ? combine(sum, "+", t.value) : sum, [0, 1]));
    for (let i = 0; i < vector.length; i++) {
      if (vector.some(v => !v[1])) return false;
      if (!vector[i][0]) continue;
      const pivot = basis.get(i);
      if (!pivot) {
        basis.set(i, vector);
        break;
      }
      const scale = combine(vector[i], "/", pivot[i]);
      vector = vector.map((v, j) => combine(v, "-", combine(scale, "*", pivot[j])));
    }
  }
  return basis.size === columns.length;
}

// First peel off variables uniquely determined by single-variable linear
// equations, permitting their powers in later equations without solving roots.
function determined(rows: Monomial[][], names: Set<string>) {
  const pending = new Set(names);
  while (pending.size) {
    const before = pending.size;
    for (const row of rows) {
      const open = row.filter(t => t.name && pending.has(t.name));
      if (open.length === 1 && open[0].power === 1 && open[0].value[0]) {
        pending.delete(open[0].name!);
      }
    }
    if (pending.size === before) return fullRank(rows, pending);
  }
  return true;
}

export function contradictsAssignments(line: string): boolean {
  if (line.length > 4096 || !line.includes("=") || /[\r\n]/.test(line) ||
      /\d\s*\\[dt]?frac|或|另解|多解|两组|多组|假设|反例|若|近似|约为|舍入|不成立|错误|≈|±|\\(?:approx|pm|sim)|\d\.\d/.test(line)) return false;
  const math = line.replace(/\\[()[\]]/g, "$");
  if ((math.match(/\$/g)?.length ?? 0) % 2) return false;
  const expressions = math.includes("$")
    ? Array.from(math.matchAll(/(\${1,2})([^$\n]{1,640})\1/g), m => m[2])
    : [math];
  if (expressions.length > 24 || expressions.join("").split("=").length !== math.split("=").length) return false;
  // Reject explicit transitions between examples on one line. A preliminary
  // definition may precede the system (e.g. a forcing function).
  if (/[。；;].*(?:例\s*\d|另题)/.test(line)) return false;
  const assignments = new Map<string, Ratio>();
  const definitions = new Set<string>();
  const rows: Monomial[][] = [];
  for (const expression of expressions) {
    for (const eq of normalizeSystem(expression).split(/[,，、;；]|\\(?:Rightarrow|Longrightarrow|implies)/)) {
      if (!eq.includes("=")) continue;
      const [lhs, rhs, extra] = eq.split("=");
      if (!lhs || !rhs || extra !== undefined) return false;
      if (coefficient.test(lhs)) {
        if (definitions.has(lhs)) return false;
        definitions.add(lhs);
        const value = readNumber(rhs);
        if (value) assignments.set(lhs, value);
        continue;
      }
      const left = polynomial(lhs);
      const right = polynomial(rhs);
      if (!left || !right) continue;
      rows.push([...left, ...right.map(t => ({ ...t, value: combine([-1, 1], "*", t.value) }))]);
    }
  }
  if (!assignments.size || assignments.size > 8 || !rows.length || rows.length > 12) return false;
  const names = new Set<string>();
  let mismatch = false;
  for (const row of rows) {
    let total: Ratio = [0, 1];
    let variable = false;
    for (const term of row) {
      let value = term.value;
      if (term.name) {
        const assigned = assignments.get(term.name);
        if (!assigned) return false;
        names.add(term.name);
        variable = true;
        for (let i = 0; i < term.power; i++) value = combine(value, "*", assigned);
      }
      total = combine(total, "+", value);
    }
    if (!variable || !total[1]) return false;
    if (total[0]) mismatch = true;
  }
  return mismatch && rows.length === names.size && determined(rows, names);
}

/** A bare fraction in generated prose is emitted as literal TeX by Pandoc.
 * Only delimit a complete simple equation. Never infer or alter any operands. */
export function delimitReviewFractions(draft: string) {
  if (!draft.includes("\\frac{")) return draft;
  const equation = /(^|[\s，。；：])([A-Za-z](?:\([A-Za-z]\))? *= *\\frac\{[A-Za-z0-9.+^-]{1,40}\}\{[A-Za-z0-9.+^-]{1,40}\})(?= *[，。；、→]| *$)/gu;
  let fence = "", math = "";
  return draft.split("\n").map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      return line;
    }
    if (marker) { fence = marker; return line; }
    if (/^ {4}|^\t|[`<>|]|\\\$/.test(line)) return line;
    const inMath = !!math;
    for (const [token] of line.matchAll(/\$\$?|\\[[\]()]/gu)) {
      if (math) {
        if (math === token) math = "";
      } else math = token === "\\[" ? "\\]" : token === "\\(" ? "\\)" : token;
    }
    // Stop at the first math delimiter. Avoid touching later quoted formulas.
    if (inMath || math || !line.includes("\\frac{") || /[《“]|(?:出处|来源)[：:]/u.test(line)) return line;
    const end = line.search(/\$|\\[[\]()]/u);
    const start = end < 0 ? line : line.slice(0, end);
    return start.replace(equation, (_, space, expr) => space + "$" + expr + "$") + line.slice(start.length);
  }).join("\n");
}
