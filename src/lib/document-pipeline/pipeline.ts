import { createHash } from "node:crypto";
import { MinerUError } from "@/lib/parse/mineru";
import type {
  DocumentBlock,
  DocumentParser,
  ParseInput,
  ParseResult,
  ParsedAsset,
  ProgressCallback,
} from "./types";
import { renderDocumentToMarkdown } from "./renderer";
import { TextLocalParser } from "./parsers/text-local-parser";
import { MinerUParser } from "./parsers/mineru-parser";
import { LocalOfficeParser } from "./parsers/office-local-parser";
import { extensionOf, MAX_MINERU_FILE_BYTES } from "./parsers/utils";
import { buildParseQualityReport } from "./quality-checker";

export interface PipelineResult {
  content: string;
  status: "parsed";
  metadata: ParseResult["metadata"];
  blocks: DocumentBlock[];
  structureBlocks?: DocumentBlock[];
  assets: ParsedAsset[];
}

// Avoid repeating the same rejected authentication for every deck in a batch.
// Only the credential fingerprint is cached. Rotation takes effect immediately.
const deniedUntil = new Map<string, number>();

async function parseDocument(parser: DocumentParser, input: ParseInput, onProgress?: ProgressCallback) {
  const local = new LocalOfficeParser();
  const fallback = { ...input, apiKeys: {} };
  if (!(parser instanceof MinerUParser) || !input.apiKeys.mineru || !local.canParse(fallback)) {
    return parser.parse(input, onProgress);
  }

  const key = createHash("sha256").update(input.apiKeys.mineru).digest("hex");
  if ((deniedUntil.get(key) ?? 0) <= Date.now()) {
    try {
      return await parser.parse(input, onProgress);
    } catch (error) {
      if (!(error instanceof MinerUError) || error.code !== 401) throw error;
      if (deniedUntil.size >= 128) deniedUntil.clear();
      deniedUntil.set(key, Date.now() + 60_000);
    }
  }

  const result = await local.parse(fallback);
  if (!result.blocks.length) throw new Error("云解析鉴权失败，本地未能提取 Office 内容");
  result.metadata.parseWarnings.push("云解析鉴权失败，已使用本地 Office 解析，请核对图片和嵌入公式");
  return result;
}

export class DocumentPipeline {
  // 任务 05：独立图片解析器与逐图视觉分析已删除；文档内图片仅保留
  // 原始资源（FileAssetResource），由最终多模态模型按引用消费。
  private parsers: DocumentParser[] = [
    new TextLocalParser(),
    new LocalOfficeParser(),
    new MinerUParser(),
  ];

  async run(input: ParseInput, onProgress?: ProgressCallback): Promise<PipelineResult> {
    const startedAt = new Date().toISOString();

    const parser = this.parsers.find((p) => p.canParse(input));
    if (!parser) {
      const ext = extensionOf(input.filename);
      const isPdf = ext === "pdf" || input.mimeType === "application/pdf";
      if (isPdf && input.data.length > MAX_MINERU_FILE_BYTES) {
        throw new Error("PDF 文件超过 200MB 解析上限，请压缩或拆分后重试");
      }
      throw new Error(`不支持的文件类型: .${ext || input.mimeType}`);
    }

    const parseResult = await parseDocument(parser, input, onProgress);

    const content = renderDocumentToMarkdown(parseResult.blocks);
    const completedAt = new Date().toISOString();

    // 覆盖率分子是渲染文本的字符数，分母必须同单位：文本文件按 UTF-8
    // 解码后的字符数计算，否则中文（每字 3 字节）的覆盖率会被低估约三倍，
    // 无法达到 0.5 的门槛；二进制（PDF/图片）保持字节数作为启发式基准。
    const originalSize =
      parser instanceof TextLocalParser
        ? input.data.toString("utf8").length
        : input.data.length;

    const qualityReport = buildParseQualityReport({
      blocks: parseResult.blocks,
      assets: parseResult.assets,
      content,
      metadata: parseResult.metadata,
      originalSize,
    });

    return {
      content,
      status: "parsed",
      metadata: {
        ...parseResult.metadata,
        parseStartedAt: startedAt,
        parseCompletedAt: completedAt,
        parseReport: qualityReport,
      },
      blocks: parseResult.blocks,
      ...(parseResult.structureBlocks ? { structureBlocks: parseResult.structureBlocks } : {}),
      assets: parseResult.assets,
    };
  }
}
