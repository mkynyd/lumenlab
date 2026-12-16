export type LearningIntent = "outline" | "practice" | "check_practice" | "first_hint";

const MATERIAL = /讲义|课件|教材|课堂笔记|复习资料|课本|教学资料|章节|课程笔记/;
const FIRST_ERROR = /(?:第[一1]|最早|最先|首次|开始)[^。；\n]{0,15}(?:错|不对|偏离|不一致|分歧|出问题)|(?:从哪[一里步]|哪一步)(?:开始|起)[^。；\n]{0,8}(?:错|不对|偏离|分歧)/;
const NO_SOLUTIONS = /(?:不要|不许|不需|不用|不必|先别|暂不|别|不得|禁止|不)[^，。；！？\n]{0,7}(?:答案|解析|解答|结论|解法|剧透)|只(?:要|出|给|列|展示|输出)(?:题目|题干|试题|问题)|做完(?:后|再).{0,5}(?:揭晓|答案|解析)/;
const DELAY_SOLUTIONS = /(?:独立|自己)(?:先)?(?:作答|解题|做(?:完|题)?|试[试做]?|答题)|(?:隐藏|遮住|遮挡|收起|保密|省略|留空|不展示|暂缓)(?:参考|正确|全部|所有|标准|本轮|本次|每题的|题目和)?(?:答案|解析|解答)|(?:答案|解析|解答)(?:先|暂时|暂|现在|本轮|都|要|请){0,3}(?:不|别|隐藏|保密|遮挡|留空|收起|等我|稍后|下轮|下一轮)|(?:等我|待我|我)(?:自己|独立|先|全部|做完|交卷|提交|作答|答完|回答|做题|做|答题|选完|尝试|写完){1,5}(?:之后|以后|后|完|了)?[，,]?(?:再|才|就)?(?:给|说|讲|附|出|揭|告诉|公布|提供|显示|看|判|讲解|批改|反馈|对|发|$)|(?:作答|答完|交卷|提交)(?:之后|以后|后|了)?(?:再|才).{0,6}(?:答案|解析|解答|批改|揭晓)/;
const REVIEW_EXISTING = /(?:检查|校对|核查|批改|评估|审核|复核|审查).{0,22}(?:答[案题]|题目|练习|评分|试题)|(?:练习题|试题|出过的题).{0,15}(?:检查|批改|校对|核查|审查)/;
const PRACTICE = /(?:编写|生成|设计|改写成|改成|编成|变成|制成|转为|转成|转换为|做成|命制|拟定|给我来|来一组|来几道|(?<!输|列|指|提|找|看|推)出|再出|编制)[^。；！？\n]{0,22}(?:练习(?:题)?|复习题|自测(?:题)?|测验|单选|多选|选择题|判断题|填空题|简答题|计算题|变式题|模拟题|道题|[0-9一二三四五六七八九十两]题)|(?:给我|来)(?:[0-9一二三四五六七八九十两几]+[道套组])?(?:练习题|复习题|自测题|单选题|选择题)|(?:请|给我|帮我|根据|基于|想要|再|^).{0,20}出题/;
const OUTLINE = /整理|梳理|提纲|知识结构|章节结构|分章概括|分章归纳/;

/** File extensions do not describe the requested deliverable. Classify the
 * user's own task before matching optional skill triggers and filenames. */
export function learningIntent(query: string): LearningIntent | null {
  const text = query.normalize("NFKC").replace(/\s+/g, "").slice(0, 4096);
  if (FIRST_ERROR.test(text) && /只|指出|找出|分歧|解法|从哪|哪一步/.test(text) &&
      !/程序|编译|报错|代码|调试日志|测试用例|不要只|不只|不仅|完整解答|所有错误/.test(text)) return "first_hint";
  const positive = text.replace(/(?:不用|不需|不必|不要|不要再|别|不再|不|无需|禁止|避免)(?:再|另|新|继续|额外)?(?:出|生成|编|给|提供|做|设计)[^。；，,！？\n]{0,14}(?:题|练习|测验)/g, "");
  // "出题后检查" still asks us to write, "检查刚才生成的练习" does not.
  const write = positive.search(PRACTICE);
  const check = positive.search(REVIEW_EXISTING);
  const rewriting = /另出|重新出|重新生成|再出/.test(positive);
  if (check >= 0 && !rewriting && (write < 0 || check < write || /生成的(?:练习|试题)|已有|原有/.test(positive))) {
    return "check_practice";
  }
  if (write >= 0 && (rewriting || !/习题答案|提取原题|不要改题|生成的练习|生成的试题|试卷分析|题型分布/.test(positive))) return "practice";
  if (check >= 0) return "check_practice";
  const deliverable = positive.replace(/(?:不(?:用|需|必|要|想)|别|无需|禁止|避免)[^。；，,！？\n]*/g, "");
  if (MATERIAL.test(text) && OUTLINE.test(deliverable) && !/提取考点|考点分析|制定.{0,5}计划|论文初稿|错题解析|实验报告|生成速记卡/.test(deliverable)) return "outline";
  return null;
}

/** Short, text-only study tasks can use a full set of pages in one pass.
 * Keep tools available for files, visuals, multi-step or external work. */
export function inlineStudyRequest(intent: LearningIntent | null, query: string) {
  if (intent !== "practice" && intent !== "outline") return false;
  if (query.length > 200 || !/讲义|课件|资料|教材|第.{1,5}[讲章节]|表格?|原文/.test(query)) return false;
  return !/制作|另存|保存|生成文件|导[出入]|下载|创建|删除|上传|更新|重命名|文档|文件|演示稿|文稿|幻灯|模板|排版|格式化|讲稿|手册|试卷|模拟卷|研究|论文|实验|核对|校验|检索|查找|搜索|联网|网上|最新|引用文献|参考文献|画|绘制|图|电路|截图|扫描|公式|证明|推导|附录|多轮|交互|计划表|\\|网址|https?:|word|excel|xlsx|ppt|docx|pdf|latex|html|csv|code|json/i.test(query);
}

export function withholdSolutions(query: string) {
  const text = query.replace(/\s+/g, "");
  const request = text.replace(/不要(?:只|仅)(?:给|写|列)(?:出)?(?:答案|解析)/g, "");
  const delayed = request.replace(/(?:不要|不用|无需|不必|别)(?:隐藏|遮挡|收起|省略|等我)/g, "");
  const clauses = delayed.split(/[，。,；;！？\n]/);
  const lastAnswer = clauses.findLast(part => /答案|解答|剧透/.test(part));
  if (lastAnswer && !NO_SOLUTIONS.test(lastAnswer) && !DELAY_SOLUTIONS.test(lastAnswer) &&
      /(?:只(?:需要|需|要|给|写|附|列|提供)|(?:最后|文末|题末|结尾)(?:再)?(?:统一|集中|单独)?(?:给|列|写|附|提供|展示)).{0,5}答案/.test(lastAnswer)) {
    return false;
  }
  return NO_SOLUTIONS.test(delayed) || DELAY_SOLUTIONS.test(delayed);
}

/** A narrow read-only request about one explicitly named, loaded diagram. */
export function singleDiagramQuestion(query: string, name: string) {
  const rest = query.toLowerCase().replace(name.toLowerCase(), "");
  return /电路|电流|电压|电阻|基尔霍夫|图中|电势|受力图|示意图|接线|几何图/.test(query) &&
    /解|求|计算|分析|方向|极性|如何|为什么|哪里|怎么|多少|是什么/.test(rest) &&
    !/另|上一|刚才|历史|比较|对比|结合|参考资料|讲义|课件|笔记|其他|其它|全部|所有|两张|文件|放大|局部|剪裁|裁剪|下载|输出文件|导出|报告|生成|整理|出题|创建|保存|编辑|删除|画|绘|搜索|联网|检索|动画|脚本|代码|编程|制作|word|docx|excel|ppt|pdf|https?:|\.md\b|\.txt\b/.test(rest);
}

export const CIRCUIT_CHECK = "电路题先按图复述元件与节点关系、交点是否连接、箭头和参考极性，再列方程。三相题先核对星形或三角形连接，区分线量与相量。细线、方向、小字或单位无法看清时精确指出待确认的位置，不猜接线或数值。";

export function subjectGuidance(query: string) {
  const reminders: string[] = [];
  if (/电路|节点电压|回路电流|三相|相电压|线电流|基尔霍夫|KCL|KVL|运算放大器/i.test(query)) {
    reminders.push(CIRCUIT_CHECK);
  }
  if (/公式|定理|推导|证明|充分条件|必要条件|成立条件|反例/.test(query)) {
    reminders.push("写公式时紧邻给出成立条件、变量范围与单位。推导逐步核对方向、边界和代入结果，分开标明原文、推论与反例。跨行的前提要与对应结论一起核对。");
  }
  if (/论文|研究报告/.test(query) && /论证|审阅|校对|审稿|检查|初稿|润色|结论/.test(query) && !/只.{0,4}(排版|格式|润色)/.test(query)) {
    reminders.push("先对齐各结论和它依赖的假设、推导或实验，指出缺失的中间步骤。相关性不能单独支持因果，未验证的引用或数据不得补写。论证核对后再处理公式与排版。");
  }
  return reminders.join("\n");
}

export function learningGuidance(intent: LearningIntent | null, query: string) {
  if (intent === "first_hint") return "只核对用户已经写出的步骤。仅指出最早偏离条件的一步、对应的原条件和一个能让用户自查的问题，随即停下。不要补完算式，不给答案、正确选项、后续步骤、第二处错误或变式。没有看到解题步骤就只请用户贴出步骤。";
  if (intent === "outline") return "本轮交付讲义的章节结构。按原章序提取主题、关键定义、公式与适用条件，保留可核对的文件和页码。按用户规定的详略输出，不扩写练习、复习日程或模拟题。";
  if (intent === "check_practice") return "核对已有题目。逐题对齐题号、已知条件、选项、标准答案与评分点，只标出有依据的问题，保留原题编号，不生成新题。";
  if (intent !== "practice") return "";
  return [
    "本轮交付练习题。按用户给定的章节、题量与难度，先归纳要考的定义和例题方法，再出题。解题所需的数值、单位、边界和图示信息要写全。检查每题是否可解，题号、选项、答案逐一对应。不要追问复习计划或考试日期。",
    "依据讲义时全部数据须有出处，引用只用实际读到的页。未指定其他格式时，题号从 1 连续编号，每题以“1. 题干”起行。单选每题默认四个不同选项，按 A. 到 D. 各占一行，恰有一个正确答案。除非用户要求文件或交互，直接用 Markdown 输出。",
    withholdSolutions(query) ? "本轮仅给用户自测。不得写答案、解析、暗示、选项对错或答案区。" :
      "未指定其他格式且未要求暂缓给出答案时，全部题目之后再单列“## 参考答案”。每题答案独立一行，单选写成“1. B — 理由”。",
  ].join("\n");
}
