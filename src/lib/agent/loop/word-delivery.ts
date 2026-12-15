/** Only direct, single-file Word requests with a complete review context. */
export function requestsDirectWord(message: string) {
  return /(?:docx|\bword\b)/i.test(message)
    && /生成|导出|做成|制作|下载|交付|输出|整理成|create|export|download/i.test(message)
    && !/(?:不要|无需|不需要|不用|不要用|不想要|禁止|do not|don't|without|no\b)\s*(?:(?:生成|输出|制作|提供|导出|下载|使用|转成|做成|生成一份|导出为|export|a)\s*)?(?:word\b|docx)|只(?:需|要|在)?(?:在)?聊天|多份|[两二三四五六七八九2-9]份|分别导出|另存为|同时输出/iu.test(message)
    && !/不要(?:生成|导出|下载)|无需(?:生成|导出|下载)|不(?:生成|导出|下载)|pptx|xlsx|pdf|同时生成|分别生成/i.test(message);
}

export class WordDeliveryError extends Error {
  constructor(truncated = false) {
    super(truncated
      ? "文档达到模型输出上限，未生成 Word 文件。请缩小范围或按章节生成。"
      : "未收到可下载的 Word 文件，请按章节生成。");
    this.name = "WordDeliveryError";
  }
}
