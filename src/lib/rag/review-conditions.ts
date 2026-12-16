// These are prompts for a second reader, not error diagnoses. A valid derivation
// can have the same surface form as one that dropped an assumption or factor.
type Check = readonly [matches: (text: string) => boolean, hint: string];

const shiftDirections = /前向.{0,180}后向|后向.{0,180}前向/;

// A quotient of transforms and a stability test both need assumptions on
// the underlying model. Do not infer missing premises from notation alone.
const initialRest = /零状态|初始静止|初始松弛|零初(?:始|态|值)|初始状态全为零|(?:初始|起始)(?:条件|状态|值)?(?:均|全)?(?:为|等于|=|是)?(?:零|0)|初态为零|初值为零/;
const transformRatio = /(?:系统函数|传递函数|变换).{0,55}(?:之比|的比值?|相除|的商)|[HG]\([sz]\)=(?:\\(?:d|t)?frac\{[A-Z]\([sz]\)\}\{[A-Z]\([sz]\)\}|[A-Z]\([sz]\)\/[A-Z]\([sz]\))/;
const powerBound = /非[零0]|不为[零0]|不等于[零0]|大于[零0]|为正|正且有限|有限正|正数|>0|≠0|0<平均功率|[Pp](?:>|≠|\\ne(?:q)?)0|0<[Pp]|[Pp]∈\(0,/;

function missingStabilityScope(s: string) {
  if (!/极点/.test(s) || !/左半平面|单位圆内|单位圆之内|实部为负|模小于1/.test(s)) return false;
  if (!/稳定|BIBO/i.test(s) || /反例|非因果|不足以|不一定|未必|不保证|不代表/.test(s)) return false;
  if (/终值定理|前提是稳定|不能.{0,18}判|不能.{0,18}推|不稳定/.test(s)) return false;
  return !/因果|右边序列|右侧序列/.test(s) || !/有理|有限阶|有限维|多项式之比/.test(s);
}

const high: Check[] = [
  [
    (s) => /极点/.test(s) && /[Ff]\(s\)|拉氏|拉普拉斯/.test(s)
      && (/终值/.test(s) || /t(?:→|\\to)(?:\+|\\,)?(?:∞|\\infty)/.test(s) && /s(?:→|\\to)0/.test(s))
      && !(/单边/.test(s) && /有理/.test(s) && /约分/.test(s) && /s[Ff]\(s\)/.test(s)),
    "单独检查终值判据的适用范围。对有理单边变换，验算约分后 sF(s) 的全部极点，检查原点单极点与其余极点并存的情况，勿与稳定判据混淆。",
  ],
  [
    (s) => /展开|部分分式/.test(s) && /系数|[A-Za-z]_\{?\d\}?=/.test(s) && /\\(?:d|t)?frac|分母/.test(s),
    "若题目要求展开，核实是否写出了系数代入后的完整等式并通分。区分待纠正的原式、系数计算与最终等式。",
  ],
  [
    (s) => /微分方程/.test(s) && /齐次解/.test(s) && /特解/.test(s) && !/线性|相应齐次/.test(s),
    "检查方程的线性前提，区分齐次通解与任意一个齐次解。",
  ],
  [
    (s) => /移位|位移|时移/.test(s) && /原序列不变|只改变.{0,14}位置/.test(s) && !/双边|单边|边界|初始项/.test(s),
    "区分单边与双边移位，检查边界样值是否进入变换。",
  ],
  [
    (s) => transformRatio.test(s) && !initialRest.test(s) && !/不能|不等于|并非/.test(s),
    "核对变换之比的定义是否交代初始状态，检查附加响应能否忽略。",
  ],
  [
    missingStabilityScope,
    "核对从极点分布推出稳定性的前提，逐项确认因果性、有理性及收敛区域。",
  ],
  [
    (s) => /功率信号/.test(s) && /平均功率.{0,12}有限|[Pp]<(?:∞|\\infty)/.test(s) && !powerBound.test(s),
    "检查功率定义的上下界是否齐全，用平均功率为零的边界情形反查分类。",
  ],
  [
    (s) => /收敛域|\bROC\b/i.test(s) && /存在的?条件|存在的?范围|以极点为边界/.test(s)
      && !/绝对可积|绝对收敛|绝对可和|有理|收敛积分/.test(s),
    "按原定义核对收敛判据，区分定义和特定函数类型下的边界性质。",
  ],
  [
    (s) => /收敛域|收敛条件|\broc\b/i.test(s) && /趋[于向]?零|趋[于向]?0|极限为零|(?:lim|→|\\to).{0,80}(?:=0|为零)|两端均为零/i.test(s)
      && !/不充分|不等价|不足以|不能(?:保证|推出|说明|替代|代替)|不保证|不代表|仍发散|反例/.test(s),
    "对照收敛定义，检验趋零能否推出绝对收敛，用边界反例验证。",
  ],
  [
    (s) => /绝对可积|绝对收敛/.test(s) && /能量|平方可积|所有|均满足|只适用|必须|必要|等价/.test(s)
      && !/非必要|不必要|不是必要|不等价|不保证|不推出|反例|不一定|不意味着|未必|不能推出/.test(s),
    "区分可积性假设与存在性结论，核对蕴含方向并寻找反例。",
  ],
  [
    (s) => /因果/.test(s) && (initialRest.test(s) || /LTI系统具有/i.test(s))
      && !/不能|不足以|不推出|不保证|未必|不一定|非因果|反例|不成立|不意味着/.test(s)
      && !/因果(?:的)?(?:线性|LTI|有理|序列)|因果(?:性|的)判据|(?:若|对|假定|假设|对于)因果系统/i.test(s)
      && !(/因果系统/.test(s) && !/(?:是|为|属于|必然|均为)因果系统/.test(s)),
    "分别验证初始状态与因果性，检查是否排除了依赖未来输入的反例。",
  ],
  [
    (s) => /围线|围道|闭合路径|积分路径|∮|\\oint/.test(s) && /收敛|极点|奇点|∮|\\oint/.test(s)
      && (!/逆时针|正向/.test(s) || !/原点/.test(s) || !/ROC|收敛域/i.test(s) || /极点都|所有极点|全部极点/.test(s)),
    "核对积分路径的适用域、方向及包围的奇点，检查内外留数的符号。",
  ],
  [
    (s) => /单位圆|虚轴/.test(s) && /DTFT|傅[里氏]|变换关系|上的.{0,4}变换|变换在/i.test(s) && !/收敛域|ROC/i.test(s),
    "核对取值路径是否在原变换收敛域内，区分形式代入与实际存在。",
  ],
  [
    (s) => /冲激|狄拉克|δ|\\delta/.test(s) && /阶导|配平|微分产生|比较得|(?:跳变|匹配|相平衡).{0,120}(?:系数|=|导数|求导)/.test(s),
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
    (s) => /抽样|采样|带限|截止频率/.test(s) && /最低|最高|临界|唯一|恢复|重建|混叠|不大于/.test(s)
      && !/严格大于|端点|边缘谱线|带边谱线|临界.{0,15}(?:不保证|未必)/.test(s),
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
function normalizedClaim(line: string) {
  return line.slice(0, 4096).normalize("NFKC").replace(/[\s$*`]/g, "");
}

export function inspectConditions(line: string, context?: { prior: string; current: string }) {
  const text = normalizedClaim(line);
  const prior = context && normalizedClaim(context.prior);
  const current = context && normalizedClaim(context.current);
  const hints: string[] = [];
  let priority = 0;
  if (!text || /^(?:#+|[-+>]?\[?(?:出处|来源|参考资料|参考文献)[:：])/.test(text)) {
    return { hints, priority };
  }

  for (const [level, checks] of [[3, high], [2, specific], [1, general]] as const) {
    for (const [matches, hint] of checks) {
      if (!matches(text)) continue;
      // Discard risks from earlier lines before selecting the two strongest
      // matches. Otherwise unrelated earlier hints can hide this line's risk.
      if (prior && matches(prior) && !matches(current ?? "")) continue;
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
