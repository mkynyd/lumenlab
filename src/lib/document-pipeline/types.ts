import type { ParseQualityReport } from "./quality-checker";

export type DocumentBlock =
  | TextBlock
  | HeadingBlock
  | TableBlock
  | FormulaBlock
  | ImageBlock
  | CodeBlock
  | PageBreakBlock;

export interface BaseBlock {
  type: DocumentBlock["type"];
  id: string;
  pageNumber?: number;
  slideNumber?: number;
}

export interface TextBlock extends BaseBlock {
  type: "text";
  content: string;
  /**
   * content 是可信的 Markdown 源码（.md 文件或模型产出的 Markdown），
   * 渲染回 Markdown 时不做转义，保留行内格式与行内公式。
   * 未设置时按纯文本处理，转义所有 Markdown 特殊字符。
   */
  preserveMarkdown?: boolean;
}
export interface HeadingBlock extends BaseBlock {
  type: "heading";
  level: number;
  content: string;
  preserveMarkdown?: boolean;
}
export interface TableBlock extends BaseBlock { type: "table"; markdown: string; caption?: string; }
export interface FormulaBlock extends BaseBlock {
  type: "formula";
  content: string;
  /** MathML markup when the source provides it (OMML / FODP formula). */
  mathml?: string;
  /** Present only when a real LaTeX conversion exists; never guessed. */
  latex?: string;
  /** How the formula was obtained, for object-level confidence. */
  source?: "omml" | "mathml" | "ole_embedded" | "vision";
  progId?: string;
  /** Set when the object could not be decoded and was preserved as a marker. */
  unparsedReason?: string;
}
export interface ImageBlock extends BaseBlock {
  type: "image";
  assetId: string;
  relativePath: string;
  altText?: string;
  surroundingText?: string;
  visionText?: string;
  visionSummary?: string;
  extractedText?: string;
  confidence?: number;
  analysisStatus: "pending" | "skipped" | "parsed" | "failed";
  skipReason?: string;
}
export interface CodeBlock extends BaseBlock { type: "code"; language?: string; content: string; }
export interface PageBreakBlock extends BaseBlock { type: "page-break"; }

export interface ParsedAsset {
  id: string;
  relativePath: string;
  mimeType: string;
  buffer: Buffer;
  sha256: string;
}

export interface ParseInput {
  userId: string;
  fileAssetId: string;
  filename: string;
  mimeType: string;
  data: Buffer;
  apiKeys: { mineru?: string };
}

export type ProgressCallback = (stage: string, progress?: { current: number; total: number }) => void;

export interface ParseResult {
  blocks: DocumentBlock[];
  structureBlocks?: DocumentBlock[];
  assets: ParsedAsset[];
  metadata: ParsingMetadata;
}

export interface ParsingMetadata {
  parser: string;
  pipelineVersion: string;
  sourceKind: string;
  assetCount: number;
  parseStartedAt: string;
  parseCompletedAt: string;
  parseWarnings: string[];
  pageCount?: number;
  strategy?: string;
  parseReport?: ParseQualityReport;
  visualRead?: { candidates: number; attempted: number; transcribed: number; partial: boolean };
}

export interface DocumentParser {
  readonly parserId: string;
  readonly sourceKind: string;
  canParse(input: ParseInput): boolean;
  parse(input: ParseInput, onProgress?: ProgressCallback): Promise<ParseResult>;
}
