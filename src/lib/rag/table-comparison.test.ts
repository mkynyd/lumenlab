import { describe, expect, it } from "vitest";
import { compareTables, isTableComparison } from "./table-comparison";

const first = "表 4 性能对照\n算法名称 平均访问时间（ns） 命中率（%） 访问次数\nFIFO 18.6 87.2 10000\nRandom 21.8 83.4 10000\n第四讲 · 1";
const second = "续表 4\nLRU 12.4 93.7 10000\nLFU 14.9 91.1 10000\n结果讨论\n预热时间为 1.2 ms";
const query = "表里哪种算法的平均访问时间最短？";
const input = { fileId: "f", runId: "r", pages: [{ pageNumber: 1, text: first }, { pageNumber: 2, text: second }] };
const check = (q = query, text = second) => compareTables({ ...input, query: q, pages: [input.pages[0], { pageNumber: 2, text }] });

describe("表格极值与证据定位", () => {
  it("保留跨页表头、列、单位和其他行，剔除表外数字", () => {
    const [min] = check();
    expect(min.cell).toMatchObject({ header: "平均访问时间", row: "LRU", value: "12.4", unit: "ns", page: 2 });
    expect(min.headerPage).toBe(1);
    expect(min.rows.map(r => r.value)).toEqual(["18.6", "21.8", "12.4", "14.9"]);
    expect(check("表里平均访问时间最大的是哪一行？")[0].cell).toMatchObject({ row: "Random", value: "21.8", page: 1 });
    expect(check("表中第三列最大值、行名和单位？")[0].cell).toMatchObject({ row: "LRU", value: "93.7", unit: "%" });
    expect(check("表中命中率最低的行？")[0].cell.row).toBe("Random");
  });
  it("同一页码但解析版本、文件或原始内容变化即失效", () => {
    const [min] = check();
    const key = min.cell.key;
    expect(compareTables({ ...input, key })).toEqual([min]);
    expect(compareTables({ ...input, key, runId: "other" })).toEqual([]);
    expect(compareTables({ ...input, key, fileId: "other" })).toEqual([]);
    expect(compareTables({ ...input, key, pages: [{ pageNumber: 1, text: first.replace("18.6", "18.3") }, input.pages[1]] })).toEqual([]);
  });
  it("相邻的同形续行、重复表头和并列值", () => {
    expect(check(query, second.slice(5))[0].cell.row).toBe("LRU");
    expect(check(query, second.replace("续表 4", first.split("\n")[1]))[0].cell.row).toBe("LRU");
    expect(check(query, second.replace("14.9", "12.4")).map(t => t.cell.row)).toEqual(["LRU", "LFU"]);
  });
  it("页眉不能截断续表，页首模糊的内容不能静默忽略", () => {
    expect(check(query, "第四讲 缓存替换\n" + second)[0].cell.row).toBe("LRU");
    expect(check(query, "不可读 17.7 ms\n" + second)).toEqual([]);
  });
  it("无续表编号时识别重复页眉，不把上一页的局部最小值当作全表结论", () => {
    const title = "第四讲 缓存替换\n";
    const tail = second.slice(5);
    const boundary = (prefix: string, next: string) => compareTables({
      ...input, query, pages: [{ pageNumber: 1, text: prefix + first }, { pageNumber: 2, text: next + tail }],
    });
    for (const prefix of [title, title + first.split("\n")[1] + "\n", title + "表 4 性能对照\n"]) {
      const result = boundary(title, prefix);
      expect(result).toHaveLength(1);
      expect(result[0].cell).toMatchObject({ row: "LRU", page: 2, value: "12.4" });
      expect(result[0].rows).toHaveLength(4);
    }
    expect(boundary("", "新实验 注释\n")).toEqual([]);
    expect(boundary(title, title + "来源不明\n")).toEqual([]);
    expect(boundary("", "未识别名称\n")).toEqual([]);
  });
  it("两列表也不能替换用户指定的指标或忽略残缺行", () => {
    const run = (line: string, text = "表中耗时最大的是哪一行？") => compareTables({
      ...input, query: text, pages: [{ pageNumber: 1, text: "名称 耗时（ms）\n深圳 1\n北京 2\n" + line + "\n武汉 7" }],
    });
    expect(run("广州 缺测")).toEqual([]);
    expect(run("广州")).toEqual([]);
    expect(run("广州 3", "表中准确率最高的是哪一行？")).toEqual([]);
    expect(run("广州 3", "这一列的最大值是多少，属于哪一行，单位是什么？")[0].cell.row).toBe("武汉");
  });
  it("不同编号的表或非相邻页不拼接", () => {
    expect(check(query, second.replace("续表 4", "续表 5"))[0].cell.row).toBe("FIFO");
    expect(check(query, "表 5 其他结果\n" + second.slice(5))[0].cell.row).toBe("FIFO");
    expect(compareTables({ ...input, query, pages: [input.pages[0], { pageNumber: 4, text: second }] })[0].cell.row).toBe("FIFO");
  });
  it("缺列、单位混杂、裁剪、歧义和多任务不能被当成确认结果", () => {
    expect(check(query, second.replace("12.4 ", ""))).toEqual([]);
    expect(check(query, second.replace("12.4", "12.4ms"))).toEqual([]);
    expect(check("这一列的最大值是多少？")).toEqual([]);
    expect(check("表中平均访问时间和命中率最高？")).toEqual([]);
    expect(check("表中平均访问时间第三列最小？")).toEqual([]);
    expect(isTableComparison("表中最大值和最小值")).toBe(false);
    expect(isTableComparison("简述最短路径算法")).toBe(false);
    expect(compareTables({ ...input, query, pages: [{ ...input.pages[0], clipped: true }] })).toEqual([]);
  });
  it("遵守表号、过滤条件、异常精度和缺失值", () => {
    expect(check("表 4 平均访问时间最短的是哪一行？")[0].cell.row).toBe("LRU");
    expect(check("表 5 平均访问时间最短的是哪一行？")).toEqual([]);
    expect(check("表里除了 LRU 的哪种算法平均访问时间最短？")).toEqual([]);
    expect(check("表中命中率超过 95% 的算法里平均访问时间最短的行？")).toEqual([]);
    expect(check(query, second.replace("12.4", "12.4000000000000001"))).toEqual([]);
    expect(check(query, second.replace("12.4 93.7 10000", "未知 未知 未知"))).toEqual([]);
    expect(check(query, second.replace("12.4", "1e-400"))).toEqual([]);
  });
  it.each([
    "表里排除 LRU 后，平均访问时间最短的是哪一行？",
    "表里 FIFO 和 Random 两者中哪种算法的平均访问时间最短？",
    "表里fifo与random谁的平均访问时间最短？",
    "表里前 2 行的平均访问时间最短的是哪种算法？",
  ])("局部比较不附全表极值 %s", q => expect(check(q)).toEqual([]));
  it("前导小数点可比较，读不清的尾注行不能截断并声明结果", () => {
    const start = "算法 耗时（ms）\nA 3\nB 4";
    const run = (...texts: string[]) => compareTables({
      ...input, query: "表中耗时最短？", pages: texts.map((text, i) => ({ text, pageNumber: i + 1 })),
    });
    expect(run(start + "\nC .5\nD 1")[0].cell).toMatchObject({ row: "C", value: ".5" });
    for (const suffix of ["0.5*", "0.5†", "<0.1", "0.5±0.2", "1O3", "≥3", "—"]) {
      expect(run(start + `\nC ${suffix}\nD 1`)).toEqual([]);
      expect(run(start, `C ${suffix}\nD 1`)).toEqual([]);
    }
  });
  it("识别管道与单行 HTML，处理负数、千分位，遇合并单元格退回正文", () => {
    const run = (text: string) => compareTables({ ...input, query: "表格中耗时最短？", pages: [{ pageNumber: 9, text }] });
    const pipe = "| 实验组 | 耗时 (ms) |\n|:--|--:|\n| A 组 | 1,000 |\n| B 组 | −2.5 |";
    expect(run(pipe)[0].cell).toMatchObject({ value: "-2.5", row: "B 组", unit: "ms" });
    const html = "<table><tr><th>实验组</th><th>耗时/ms</th></tr><tr><td>A</td><td>1,000</td></tr><tr><td>B</td><td>3</td></tr></table>";
    expect(run(html)[0].cell).toMatchObject({ value: "3", row: "B", unit: "ms" });
    expect(run(html.replace("<th>", '<th colspan="2">'))).toEqual([]);
  });
});
