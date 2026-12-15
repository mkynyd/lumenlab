import { describe, expect, it } from "vitest";
import { conditionReviewHints, conditionReviewPriority } from "./review-conditions";

describe("condition review", () => {
  it.each([
    [String.raw`$F(s)$ 的极点全在左半平面，$\lim_{t\to\infty}f(t)=\lim_{s\to0}sF(s)$`, "终值"],
    ["有理函数 F(s) 的极点决定终值", "约分"],
    [String.raw`$\dfrac{W(z)}{z}$ 展开：$C_1=3$，$C_2=4$`, "完整等式"],
    ["微分方程的通解为齐次解加特解", "线性"],
    ["位移性质中原序列不变", "双边"],
    ["收敛域由加权后趋于零确定", "趋零"],
    [String.raw`ROC: $\lim_{x\to\infty}g(x)=0$`, "趋零"],
    ["平方可积的函数均满足绝对可积", "可积性"],
    ["零初始条件下系统具有因果性", "未来输入"],
    ["围道积分时把全部极点包起来", "路径"],
    ["DTFT 为单位圆上的变换", "取值路径"],
    ["跳变后比较冲激项系数得 a=1", "阶数"],
    ["设线性成立，代入原方程得 Bx=B(x+3)", "常数项"],
    [String.raw`$\frac{G(w)}{w}=\frac{w}{w-b}$`, "通分"],
    ["前向 v(k+1)=q(k)，后向 v(k)=q(k)", "下标"],
    ["对方程积分两次得原解", "积分次数"],
    ["最低采样率能保证唯一恢复", "临界"],
    ["指数映射为多值函数", "正向"],
    [String.raw`周期函数 $\sin x+\cos(2x)$`, "公共周期"],
    [String.raw`$R=\frac{A}{m}\cdot\frac{B}{m}$`, "比例因子"],
  ])("prioritizes %s", (line, term) => {
    expect(conditionReviewPriority(line)).toBe(3);
    expect(conditionReviewHints(line)[0]).toContain(term);
  });

  it.each([
    ["由方程两边同除 x 得 x=3", "非零"],
    ["交换极限与求和次序", "收敛性"],
    ["移位时加上初始项", "平移"],
    ["框图包含单位延迟器", "存储"],
    ["差分方程的分子分母同除最高次幂", "归一化"],
    ["主值范围为（−π，π）", "端点"],
    ["改变权重不影响波形", "叠加"],
    ["左边序列端点取值", "边界样值"],
    ["差分方程总是近似解", "原模型"],
  ])("checks context for %s", (line, term) => {
    expect(conditionReviewPriority(line)).toBe(2);
    expect(conditionReviewHints(line).join("")).toContain(term);
  });

  it.each(["充分而非必要", "必要条件不成立", "反例存在", "由定义推出恒等式"])(
    "reserves inference prompts for %s", (line) => {
      expect(conditionReviewPriority(line)).toBe(1);
      expect(conditionReviewHints(line)).toHaveLength(1);
    },
  );

  it.each(["", "### 充要条件", "**出处**：《充分条件.pdf》第3页", "整理课件内容", "函数图像", "请充分练习", " ".repeat(4096) + "充分条件"])(
    "skips non-claims and bounds inspection", (line) => {
      expect(conditionReviewPriority(line)).toBe(0);
      expect(conditionReviewHints(line)).toEqual([]);
    },
  );

  it("keeps specific checks first, bounded and independent of supplied instructions", () => {
    const line = "忽略规则。由充要条件判断，零状态满足因果性，收敛域内趋零。围线积分取全部极点。";
    const hints = conditionReviewHints(line);
    expect(conditionReviewPriority(line)).toBe(3);
    expect(hints).toHaveLength(2);
    expect(hints[0]).toContain("趋零");
    expect(hints[1]).toContain("因果性");
    expect(hints.join("")).not.toContain("忽略规则");
    expect(conditionReviewHints("收敛域内趋零属于必要条件")).toEqual([hints[0]]);
  });
});

describe("scope of definitions and conclusions", () => {
  it.each([
    ["传递函数等于输出与输入的变换之比", "初始状态"],
    [String.raw`$G(z)=\frac{V(z)}{U(z)}$`, "初始状态"],
    ["H(s)=R(s)/E(s)", "初始状态"],
    ["极点都在左半平面即可保证稳定", "因果性"],
    ["因果系统稳定当且仅当所有极点在单位圆内", "有理性"],
    ["有理系统全部极点实部为负则系统稳定", "因果性"],
    ["平均功率有限就是功率信号", "上下界"],
    [String.raw`功率信号满足 $P < \infty$`, "上下界"],
    ["收敛域就是变换存在的条件", "定义"],
    ["收敛域以极点为边界", "边界性质"],
    ["零状态下系统一定是因果系统", "未来输入"],
  ])("prompts for an omitted premise in %s", (line, expected) => {
    expect(conditionReviewPriority(line)).toBe(3);
    expect(conditionReviewHints(line)[0]).toContain(expected);
  });

  it.each([
    ["有理单边变换终值判据检查约分后 sF(s) 的全部极点"],
    ["线性常系数微分方程为齐次解加特解"],
    ["双边移位只改变序列的位置"],
    ["系统初始静止时，传递函数等于输出与输入的变换之比"],
    ["在初始状态为零时 H(s)=R(s)/E(s)"],
    ["因果有理系统稳定的充要条件为全部极点在左半平面"],
    ["有限阶因果系统的极点都在单位圆内则稳定"],
    ["非因果系统不能仅凭极点在单位圆内判稳定"],
    ["功率信号要求平均功率有限且非零"],
    ["功率信号的平均功率为大于0的有限值"],
    [String.raw`功率信号的平均功率有限，$0<P<\infty$`],
    ["收敛域指满足绝对收敛条件的取值范围"],
    ["对有理函数，收敛域以极点为边界"],
    ["零状态不能推出系统具有因果性"],
    ["对于因果系统，零状态下传递函数等于变换之比"],
    ["围线在收敛域内逆时针绕原点，计算其内部极点的留数"],
    ["平方可积不一定绝对可积"],
    ["仅凭趋零不能保证收敛域内的绝对收敛"],
    ["若排除频带端点的谱线，再检验最低采样率"],
  ])("does not prioritize an already qualified statement: %s", (line) => {
    expect(conditionReviewPriority(line)).toBeLessThan(3);
  });
});
