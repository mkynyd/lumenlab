import { describe, expect, it } from "vitest";
import { delimitReviewFractions, algebraReviewHints as hints, contradictsAssignments as contradicts } from "./review-algebra";

const tex = String.raw;

describe("algebraReviewHints", () => {
  it("checks nonadjacent terms of a scaling argument", () => {
    expect(hints(tex`$Ae=A(\frac{dr}{dt}+10r+5)=A(e-5)+5$`)[0]).toContain("Ae 与 A(e-5)+5");
    expect(hints(tex`$A(e-5)+5=Ae-5A+5=Ae+5(1-A)$`)).toEqual([]);
  });

  it("uses a preceding sample and rational definition only in the same example", () => {
    const def = tex`$y(-1)=1$。$Y(z)=\frac{0.05z^2}{(z-1)(z-0.9)}+\frac{0.9y(-1)z}{z-0.9}$，`;
    const wrong = tex`$\frac{Y}{z}=0.5\frac{z}{z-1}+0.45\frac{z}{z-0.9}$`;
    expect(hints(def + wrong)[0]).toContain("取 z=");
    expect(hints(wrong)).toEqual([]);
    expect(hints(def + "例 9：" + wrong)).toEqual([]);
    expect(hints(def + tex`$\frac{Y(z)}{z}=\frac{0.5}{z-1}+\frac{0.45}{z-0.9}$`)).toEqual([]);
  });

  it("tests a partial fraction expansion and skips samples at poles", () => {
    const lhs = tex`$$\dfrac{2q+1}{(q-5)(q+1)}=`;
    const rhs = tex`\frac{11}{6(q-5)}+\frac{1}{6(q+1)}$$`;
    expect(hints(lhs + rhs)).toEqual([]);
    const result = hints(lhs + rhs.replace("11", "10"));
    expect(result[0]).toContain("取 q=");
    expect(result[0]).not.toContain("取 q=5");
  });

  it("checks signs, powers and exact decimal arithmetic with several delimiters", () => {
    expect(hints(tex`\[P=\left(x+2\right)^2=x^2+4x+4\]`)).toEqual([]);
    expect(hints(tex`\(P=(x+2)^2=x^2+2x+4\)`)).toHaveLength(1);
    expect(hints(tex`$D=0.1x+0.2x=0.3x$`)).toEqual([]);
    expect(hints(tex`$D=\frac{z+4}{z+0.3}=\frac{1+4z^{-1}}{1+0.3z^{-1}}$`)).toEqual([]);
  });

  it("skips constraints, isolated definitions, unknown functions and unsupported syntax", () => {
    for (const line of [
      "$x+1=2x$", "$x=y=z$", "$f(t)=2u(t)-1=u(t)-u(-t)$",
      tex`$I(s)=\frac{1}{L}\frac{1}{(s-p_1)(s-p_2)}\cdot\frac{E}{L}$`,
      tex`$X=\sin(x)=x+2$`, "$X=process.exit()=x$",
      "$D=x/0=2x$", "$D=x^99=x$", "$D=9999999^6*x=x$", "$D=x+2)=x$",
    ]) expect(hints(line)).toEqual([]);
  });

  it("bounds nesting, line length, token count and emitted hints", () => {
    expect(hints("$D=" + "(".repeat(16) + "x" + ")".repeat(16) + "=2x$")).toEqual([]);
    expect(hints("$D=" + "x+".repeat(70) + "x=2x$")).toEqual([]);
    expect(hints(" ".repeat(4096) + "$D=x=2x$")).toEqual([]);
    expect(hints("$D=x=2x$ $T=y=3y$")).toHaveLength(1);
  });
});

describe("contradictsAssignments", () => {
  it("rejects the sign change in a solved coefficient system", () => {
    const row = tex`设 $r_p=B_1t^2+B_2t+B_3$，用 $3B_1=1$、$4B_1+3B_2=2$、$2B_1+2B_2+3B_3=0$ 解得 $B_1=\frac13$，$B_{2}=\frac29$，$B_3=-\frac{10}{27}$。`;
    expect(contradicts(row)).toBe(false);
    expect(contradicts(row.replace("=\\frac29", "=-\\frac29").replace("{10}", "{2}"))).toBe(true);
    expect(contradicts(row.replace("{10}", "{2}"))).toBe(true);
  });

  it("uses exact fractions in a triangular polynomial system", () => {
    const system = tex`\(2x=1,x^{2}+3y=1\) 得 $x=1/2, y=\tfrac14$`;
    expect(contradicts(system)).toBe(false);
    expect(contradicts(system.replace("14", "15"))).toBe(true);
    expect(contradicts("3A=2,A=-2/3")).toBe(true);
  });

  it("requires full rank for a coupled linear system", () => {
    expect(contradicts("$x+y=3, x-y=1$ 得 $x=2, y=1$")).toBe(false);
    expect(contradicts("$x+y=3, x-y=1$ 得 $x=1, y=2$")).toBe(true);
    expect(contradicts("$x+y=3, 2x+2y=6$ 得 $x=1, y=1$")).toBe(false);
    expect(contradicts("$2x=1$；例 2：$x=1$")).toBe(false);
  });

  it("abstains for ambiguous roots, redefinitions, partial solutions or unsupported values", () => {
    for (const row of [
      "$x^2=1$ 得 $x=2$", "$2x=1$，$x=1$ 或 $x=2$", "$3x=1$，$x=1$，$x=1/3$",
      "$x+y=1$，$x=1,y=1$", "$2x=1$，$x=1/0$", "$2x=1$，$x=0.4$",
      "$2x=2,3x=6$ 得 $x=3$", "$2x=1$，$x=1$，x=1/2",
      "$2x=1, x+y=2$ 得 $x=1$", "$2x=1$，反例 $x=1$", "$2x=1$，$x=1=x$",
      "$3x=1$，$x=1$".padEnd(5000), "$2x=1,x^6=2$ 得 $x=9999999$",
    ]) expect(contradicts(row)).toBe(false);
  });
});

describe("recurrence shift hints", () => {
  const back = "$y(n)=x(n)+ay(n-1)$";
  const forward = "$y(n+1)=x(n)+ay(n)$";
  it("compares both output indices and the input index of the same example", () => {
    const pair = "例：" + back + " 为一阶后向差分方程，" + forward + " 为一阶前向差分方程（例7-3-1）。";
    expect(hints(pair)[0]).toContain("输入 x 的下标变化为 0");
    expect(hints(pair.replace("=x(n)+ay(n)", "=x(n+1)+ay(n)"))).toEqual([]);
    expect(contradicts(pair)).toBe(false);
  });

  it("accepts alternate symbols, signs and reordered terms only for a stated equivalence", () => {
    const pair = tex`\[r[k+2]=0.3r[k+1]-v[k]\iff r[k]=-v[k-1]+0.3r[k-1]\]`;
    expect(hints(pair)[0]).toContain("均为 -2");
    expect(hints(pair.replace("v[k-1]", "v[k-2]"))).toEqual([]);
  });

  it("skips unrelated, negative, ambiguous and nonmatching pairs", () => {
    for (const pair of [
      back + "，" + forward, back + " 不等价于 " + forward,
      "后向差分方程 " + back + "；前向差分方程 " + forward,
      "例1 后向差分方程 " + back + "；例2 前向差分方程 " + forward,
      back + "等价于" + forward.replace("ay(n)", "by(n)"),
      back + "等价于" + forward.replace("ay(n)", "ay(n-1)"),
      back + "等价于" + forward.replace("x(n)", "x(n)+x(n-1)"),
      "$x(n)=x(n)+x(n-1)$ 等价于 $x(n+1)=x(n)+x(n)$",
      "前向差分 $x(n+1)-x(n)=u(n)$，后向差分 $x(n)-x(n-1)=u(n)$",
    ]) expect(hints(pair)).toEqual([]);
  });
});

describe("delimitReviewFractions", () => {
  const eq = tex`H(z)=\frac{z+4}{z+0.3}`;
  it("repairs the missing delimiters before a second, already delimited expression", () => {
    const draft = "例题：框图 " + eq + " → $h=1$";
    const result = "例题：框图 $" + eq + "$ → $h=1$";
    expect(delimitReviewFractions(draft)).toBe(result);
    expect(delimitReviewFractions(result)).toBe(result);
  });
  it("leaves examples of code, prose quotes, partial equations and math untouched", () => {
    const draft = ["```tex", eq, "```", "    " + eq, "示例 `" + eq + "`", "“" + eq + "”",
      "公式 " + eq + " + 2", "$$", eq, "$$", "\\[", eq, "\\]", "$A = " + eq + "$", "出处：" + eq,
      "| 1 | " + eq + " |"].join("\n");
    expect(delimitReviewFractions(draft)).toBe(draft);
  });
});
