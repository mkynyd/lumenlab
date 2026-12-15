// These are prompts for a second reader, not error diagnoses. A valid derivation
// can have the same surface form as one that dropped an assumption or factor.
type Check = readonly [matches: (text: string) => boolean, hint: string];

const shiftDirections = /前向.{0,180}后向|后向.{0,180}前向/;

const high: Check[] = [
  [
    (s) => /收敛域|收敛条件|\broc\b/i.test(s) && /趋[于向]?零|趋[于向]?0|极限为零|(?:lim|→|\\to).{0,80}(?:=0|为零)|两端均为零/i.test(s),
    "对照收敛定义，检验趋零能否推出绝对收敛，用边界反例验证。",
  ],
  [
    (s) => /绝对可积|绝对收敛/.test(s) && /能量|平方可积|所有|均满足|只适用|必须|必要|等价/.test(s),
    "区分可积性假设与存在性结论，核对蕴含方向并寻找反例。",
  ],
  [
    (s) => /因果/.test(s) && /零状态|初始静止|初态为零|零初始|起始状态为零|LTI系统具有/i.test(s),
    "分别验证初始状态与因果性，检查是否排除了依赖未来输入的反例。",
  ],
  [
    (s) => /围线|围道|闭合路径|积分路径|∮|\\oint/.test(s) && /收敛|极点|奇点|∮|\\oint/.test(s),
    "核对积分路径的适用域、方向及包围的奇点，检查内外留数的符号。",
  ],
  [
    (s) => /单位圆|虚轴/.test(s) && /DTFT|傅[里氏]|变换关系|上的.{0,4}变换|变换在/i.test(s) && !/收敛域|ROC/i.test(s),
    "核对取值路径是否在原变换收敛域内，区分形式代入与实际存在。",
  ],
  [
    (s) => /冲激|狄拉克|δ|\\delta/.test(s) && /阶导|配平|微分产生|比较得|(?:跳变|匹配|相平衡).{0,120}(?:系数|=|导数)/.test(s),
    "逐次求导核对奇异项阶数及系数来源，区分跳变量、初值与完整解。",
  ],
  [
    (s) => /齐次性|均匀性|叠加性|线性/.test(s) && /常数项|常数偏置|原方程|代入/.test(s) && /=/.test(s),
    "把缩放后的输入和试探输出分别代回，逐项检查常数项及等号。",
  ],
  [
    (s) => /(?:\\frac\{[A-Z](?:\([a-z]\))?\}\{[a-z]\}|[A-Z](?:\([a-z]\))?\/[a-z])=/.test(s) && /\\frac|分式|展开/.test(s),
    "通分回代，核对展开前后所除的因子，再用极限或初值验算。",
  ],
  [
    (s) => shiftDirections.test(s) && /=/.test(s),
    "核对前后两式的所有下标，逐个代入同一时刻检查移位。",
  ],
  [
    (s) => /积分两次|两次积分|多次积分|积分常数|\\iint|∬/.test(s) || /\\int|∫/.test(s) && /\(0\)[a-z]\(|初值|初始条件/.test(s),
    "逐项核对积分次数、上下限和初始项，反向求导检查遗漏或重复。",
  ],
  [
    (s) => /抽样|采样|带限|截止频率/.test(s) && /最低|最高|临界|唯一|恢复|重建|混叠|不大于/.test(s),
    "检查临界等号、频带端点及重建区间，用边界输入验证唯一性。",
  ],
  [
    (s) => /映射/.test(s) && /单值|多值|一一|多对一|可逆/.test(s),
    "分别核对正向和逆向映射，区分单值、单射与可逆。",
  ],
  [
    (s) => /周期/.test(s) && /(?:sin|cos|正弦|余弦).{1,40}[+＋].{0,8}(?:sin|cos|正弦|余弦)/i.test(s),
    "逐项检查周期，验证叠加后是否存在公共周期。",
  ],
  [
    (s) => /\\frac\{[^{}]{1,16}\}\{([a-zA-Z])\}.{0,70}\\frac\{[^{}]{1,16}\}\{\1\}/.test(s) && /[×·]|\\(?:cdot|times)/.test(s),
    "从原方程重算比例因子，核对连乘时有无重复除法或量纲变化。",
  ],
];

const specific: Check[] = [
  [
    (s) => /同除|两边.{0,6}(?:除以|约去|平方|开方|取对数)|约分/.test(s) && /[=<>≤≥]|不等式|方程|等价|推出/.test(s),
    "核对非零前提、符号与定义域，检查逆推是否增根或漏解。",
  ],
  [
    (s) => /交换|互换|调换/.test(s) && /极限|求和|积分|求导/.test(s),
    "核对交换运算次序所需的收敛性或正则性假设。",
  ],
  [
    (s) => (!s.includes("=") && shiftDirections.test(s)) || (/移位|位移|时移/.test(s) && /初值|初始|单边/.test(s)),
    "对照原式逐项平移输入和输出，检查边界样值及初始项是否同步。",
  ],
  [
    (s) => /单位延时|单位延迟|移位寄存|前面输出|延时单元/.test(s),
    "检查每个存储单元对应哪个时刻的值，核对递推式与框图是否一致。",
  ],
  [
    (s) => /差分方程|框图|同除/.test(s) && /分子分母|最高次幂|[A-Z]\([a-z]\)=\\frac/.test(s),
    "核对归一化前后的系数和移位，检查框图是否遗漏或重复存储。",
  ],
  [
    (s) => /(?:角频率|主值|取值|范围|只在|区间)/.test(s) && /[(（][−-](?:π|\\pi)[,，](?:π|\\pi)[)）]/.test(s),
    "检查周期代表区间是否覆盖完整周期，端点是否遗漏或重复。",
  ],
  [
    (s) => /零点|权重|分量系数/.test(s) && /只影响|不影响|不改变|无关/.test(s) && /波形|叠加|形状/.test(s),
    "区分单个分量与叠加结果，改变相对权重后再验证不变性。",
  ],
  [
    (s) => /左边序列|[uU]\([−-][a-z]\)/.test(s) && /端点|取值|差一|[a-z]=0|[a-z][≤<]|\\le/.test(s),
    "核对求和起止与端点取值，代入边界样值验证变换结果。",
  ],
  [
    (s) => /差分方程/.test(s) && /近似解|精确解|的近似/.test(s),
    "区分原模型与离散近似，核对近似结论适用于何种建模过程。",
  ],
];

// Broader checks should not crowd out a specific verification step.
const general: Check[] = [
  [
    (s) => /充分条件|必要条件|充要|当且仅当|等价于|反例|充分性|必要性|充分而|必要而|充分非|必要非|\biff\b/i.test(s),
    "分别验证充分性与必要性，尝试用反例检验逆命题。",
  ],
  [
    (s) => /定义|称为|判据|定理|推论|适用域|适用条件|初值|初始条件|收敛域/.test(s) && /只要|必[须然]|恒[为等]|均[为有]|所有|一定|总是|即[为可]|则|推出|要求|由此可得|可知/.test(s),
    "区分定义与推论，回查适用域、初始条件和例外情形。",
  ],
];

// Keep priority and prompt selection in lockstep even for mixed-risk lines.
function inspectConditions(line: string) {
  const text = line.slice(0, 4096).normalize("NFKC").replace(/[\s$*`]/g, "");
  const hints: string[] = [];
  let priority = 0;
  if (!text || /^(?:#+|[-+>]?\[?(?:出处|来源|参考资料|参考文献)[:：])/.test(text)) {
    return { hints, priority };
  }

  for (const [level, checks] of [[3, high], [2, specific], [1, general]] as const) {
    for (const [matches, hint] of checks) {
      if (!matches(text)) continue;
      priority ||= level;
      hints.push(hint);
      if (level === 1 || hints.length === 2) return { hints, priority };
    }
    if (level === 2 && hints.length) break;
  }
  return { hints, priority };
}

/** Inspect one draft line. Return at most two distinct, static review prompts. */
export function conditionReviewHints(line: string): string[] {
  return inspectConditions(line).hints;
}

/** 0 none, 1 general inference, 2 specific context, 3 priority verification. */
export function conditionReviewPriority(line: string): number {
  return inspectConditions(line).priority;
}
