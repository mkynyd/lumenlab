import type { LearningIntent } from "./learning-intent";
import { withholdSolutions } from "./learning-intent";

type Contract = { questions?: number; options: number; hidden: boolean };

function numberOf(raw?: string) {
  if (!raw) return undefined;
  const digit = (s: string) => "零一二三四五六七八九".indexOf(s.replace("两", "二"));
  if (/^\d+$/.test(raw)) return Number(raw);
  if (!raw.includes("十")) return digit(raw);
  const [tens, ones] = raw.split("十");
  return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
}

/** Validate ordinary numbered single-choice sets, without imposing that format
 * on mixed papers, interactive questions or a user's own submission template. */
export function exerciseContract(query: string): Contract | null {
  const q = query.normalize("NFKC").replace(/\s+/g, "");
  if (!/单(?:项)?选|选择题/.test(q) ||
      /多选|不定项|多项选择|判断题|填空题|简答题|计算题|证明题|综合题|交互|每次|一次只|逐题|一题一|按(?:照)?(?:指定|给定|我的)?(?:模板|格式)|(?:用|以|成|输出)表格|表格(?:形式|格式)|题库格式|题号从|JSON|CSV|Excel/i.test(q)) return null;
  const quantity = q.replace(/第[一二三四五六七八九十两\d]+(?:道题?|题)/g, "");
  const questions = numberOf(quantity.match(/([一二三四五六七八九十两\d]+)(?:道|题)/)?.[1]);
  const options = numberOf(q.match(/([两三四五六七八二\d])个?选项/)?.[1]) ?? 4;
  if (options < 2 || options > 8) return null;
  return { questions, options, hidden: withholdSolutions(query) };
}

const clean = (text: string) => text.normalize("NFKC").replace(/[*_`]/g, "").trim();
const numberLine = /^(?:#{1,5}\s*)?(?:(?:第\s*)?(\d{1,3})\s*题[.、:)]?|\(?(\d{1,3})[.、:)])\s*(.*)$/;
const optionLine = /^(?:[-+]\s*)?\(?([A-H])[.、:)]\s*(.*)$/;
const answerHeading = /^(?:#{1,6}\s*)?[【[]?(?:参考|正确|标准)?答案(?:与解析|及解析|和解析|汇总|解析|区)?[】\]]?\s*:?\s*$/;
const explicitAnswer = /^(?:#{1,6}\s*)?(?:【|\[)?(?:参考|正确|标准)?(?:答案|解析|解答)(?:】|\])?\s*[:为是]?\s*\(?([A-H])(?=$|[^a-zA-Z])/;
const answerValue = /^(?:(?:参考|正确|标准)?答案\s*[:为是]?\s*)?\(?([A-H])(?=$|[^a-zA-Z])/;

export function auditExercises(text: string, contract: Contract) {
  const questions: { n: number; options: string[]; bodies: string[]; stem: string }[] = [];
  const answers = new Map<number, string[]>();
  const record = (n: number, match: RegExpExecArray) => {
    const more = /^\s*[、,，/+和或及]\s*[A-H](?![A-Za-z])/.test(match.input.slice(match[0].length));
    answers.set(n, [...(answers.get(n) ?? []), more ? "" : match[1]]);
  };
  let answerSection = false;
  for (const raw of text.split("\n")) {
    const line = clean(raw);
    if (!line) continue;
    if (answerHeading.test(line)) { answerSection = true; continue; }
    const item = numberLine.exec(line);
    const current = questions.at(-1);
    if (item) {
      const n = Number(item[1] || item[2]);
      const body = item[3];
      if (answerSection) {
        const answer = answerValue.exec(body);
        if (answer) record(n, answer);
      } else if (body || line.includes("题")) {
        questions.push({ n, options: [], bodies: [], stem: body });
      }
    } else if (current && !answerSection) {
      const option = optionLine.exec(line);
      const answer = explicitAnswer.exec(line);
      if (option) { current.options.push(option[1]); current.bodies.push(option[2]); }
      else if (answer) record(current.n, answer);
      else if (!current.options.length) current.stem += line;
    }
  }
  const issues: string[] = [];
  const letters = "ABCDEFGH".slice(0, contract.options);
  if (contract.questions && questions.length !== contract.questions) {
    issues.push(`要求 ${contract.questions} 题，识别到 ${questions.length} 题`);
  }
  if (questions.some(({ n }, i) => n !== i + 1)) issues.push("题号不连续或重复");
  for (const { n, options, bodies, stem } of questions) {
    if (!stem.trim()) issues.push(`第 ${n} 题缺少题干`);
    if (options.join("") !== letters) issues.push(`第 ${n} 题选项应为 ${letters.split("").join("、")}`);
    else if (new Set(bodies).size !== bodies.length || bodies.some(s => !s.trim())) {
      issues.push(`第 ${n} 题有空白或重复选项`);
    }
    const keys = answers.get(n) ?? [];
    if (!contract.hidden && (keys.length !== 1 || !options.includes(keys[0]))) {
      issues.push(`第 ${n} 题缺少唯一对应的答案`);
    }
  }
  if ([...answers.keys()].some(n => !questions.some(q => q.n === n))) issues.push("部分答案没有对应题号");
  return { count: questions.length, issues };
}

/** Do not guess a replacement answer. Mark the exact structural defect and
 * retain the user's usable questions. A request for clarification is not a quiz. */
export function reviewExercises(draft: string, contract: Contract) {
  const { count, issues } = auditExercises(draft, contract);
  if (!count || !issues.length) return draft;
  return `> 题目校对提醒　${issues.slice(0, 5).join("。")}。${issues.length > 5 ? "另有题目需要核对。" : ""}\n\n${draft}`;
}

// In plain Markdown, an option at the start of the next source line otherwise
// collapses onto the previous one. Only add breaks inside a recognized quiz.
function separateOptions(draft: string) {
  const lines = draft.split("\n");
  let fenced = false;
  for (let i = 1; i < lines.length; i++) {
    if (/^\s*(?:```|~~~)/.test(lines[i - 1])) fenced = !fenced;
    if (!fenced && optionLine.test(clean(lines[i])) && lines[i - 1].trim() &&
        !/(?: {2}|\\|<br\s*\/?>)$/.test(lines[i - 1])) {
      lines[i - 1] += "  ";
    }
  }
  return lines.join("\n");
}

const explanationStart = /^(?:#{1,6}\s*)?[【[]?(?:参考|正确|标准)?(?:答案|解析|解答|正确选项|解题思路|解题过程)\s*(?:[】\]:为是(]|$)/;
const solutionLine = /^(?:#{1,6}\s*)?(?:[【[]?(?:参考|正确|标准)?答案(?:与解析|及解析|和解析|汇总|解析|区|速查|一览|列表|对照|表)[】\]]?|正确的(?:选项)?(?:是|为)\s*[(【[]?\s*[A-H](?![a-zA-Z])|(?:所以|由此|因此|故|本题|正确选项|最终|应该|应|则|可见)\s*(?:应|为|是)?\s*选(?:项|择)?\s*[:为是]?\s*[(【[]?\s*[A-H](?![a-zA-Z])|选\s*[(【[]?\s*[A-H](?=$|[）)】\]。，,！!;；\s])|[A-H]\s*(?:项|选项)?(?:为|是)?正确(?:的|答案|选项)?(?:$|[。!！,，]))/;
const stripChecks = (raw: string) => raw
  .replace(/^(\s*(?:[-+*]\s*)?)[✓✅✔✗✘❌]\uFE0F?\s*/u, "$1")
  .replace(/\s*(?:\*{0,2}(?:[（(]?(?:正确|参考)?答案\s*[：:为是]\s*[A-H][）)]?|[✓✅✔✗✘❌]\uFE0F?|[（(](?:正确|错误)[）)])\*{0,2})\s*$/u, "")
  .trimEnd();

function hideAnswerSection(draft: string, contract: Contract | null) {
  const result: string[] = [];
  const lines = draft.split("\n");
  const normalized = lines.map(raw => clean(raw).replace(/^>\s*|^[-+]\s+/, ""));
  // An explanation itself can be a numbered list. In a choice set, resume
  // only for a numbered stem followed by an actual block of options.
  let nextBlockHasOptions = false;
  const starts = new Set<number>();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = normalized[i];
    if (optionLine.test(stripChecks(line))) nextBlockHasOptions = true;
    else if (numberLine.test(line)) {
      if (contract ? nextBlockHasOptions : /题|[?？]|求|计算|说明|证明|简述|试述|选择/.test(line)) starts.add(i);
      nextBlockHasOptions = false;
    }
  }
  let explanation = false;
  let seenQuestion = false;
  for (const [i, line] of normalized.entries()) {
    if (answerHeading.test(line)) break;
    const body = numberLine.exec(line)?.[3] ?? line;
    const answerKey = contract && seenQuestion && body !== line && !starts.has(i) && answerValue.test(body);
    if (answerKey || explanationStart.test(body) || explicitAnswer.test(body) || solutionLine.test(body)) {
      explanation = true;
      continue;
    }
    if (starts.has(i)) {
      seenQuestion = true;
      explanation = false;
    }
    if (!explanation) result.push(stripChecks(lines[i]));
  }
  return result.join("\n").trim() || "本次输出包含答案，已隐藏。请重新生成题目。";
}

export function learningReview(intent: LearningIntent | null, query: string) {
  const first = intent === "first_hint";
  const practice = intent === "practice";
  const contract = practice ? exerciseContract(query) : null;
  const hidden = first || (practice && withholdSolutions(query));
  if (!contract && !hidden) return;
  return {
    hidden,
    async reviewDraft(draft: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (first) {
        const hint = draft.split(/(?:^|\n|(?<=[。！？]))\s*(?:(?:#+|>|[-+]|\d+[.、)])\s*)?\**(?:继续(?:计算|求解|推导)|后续步骤|第二处(?:错误|分歧)|完整解法|正确答案|最终答案|参考答案|答案[：:是为]|变式题|接下来[，,：:])/u)[0].trim();
        return hint || "请贴出你写下的第一步和对应条件，我会从这里开始核对。";
      }
      const visible = hidden ? hideAnswerSection(draft, contract) : draft;
      return contract ? separateOptions(reviewExercises(visible, contract)) : visible;
    },
  };
}
