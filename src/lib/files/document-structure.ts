/**
 * P1 document structure persistence. Page and object rows are derived from
 * the parser's own block tree, so Agent knowledge access can enumerate
 * coverage instead of treating a flat Markdown string as the whole document.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { DocumentBlock, ParsingMetadata } from "@/lib/document-pipeline/types";
import { assembleDocumentPages } from "./document-pages";

export interface PersistDocumentStructureInput {
  parseRunId: string;
  fileAssetId: string;
  userId: string;
  blocks: readonly DocumentBlock[];
  metadata: ParsingMetadata;
  status?: "completed" | "partial";
}

function contentHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function pageOf(block: DocumentBlock): { pageNumber: number; label: string | null } {
  if (block.pageNumber && block.pageNumber > 0) {
    return { pageNumber: block.pageNumber, label: `第 ${block.pageNumber} 页` };
  }
  if (block.slideNumber && block.slideNumber > 0) {
    return { pageNumber: block.slideNumber, label: `第 ${block.slideNumber} 页` };
  }
  return { pageNumber: 0, label: "未分页" };
}

function textOf(block: DocumentBlock): string | null {
  switch (block.type) {
    case "text":
    case "heading":
    case "code":
    case "formula":
      return block.content;
    case "table":
      return block.markdown;
    case "image":
      return block.altText ?? block.extractedText ?? block.visionSummary ?? null;
    default:
      return null;
  }
}

function metadataOf(block: DocumentBlock): Prisma.InputJsonObject {
  const base: Record<string, unknown> = {
    blockType: block.type,
    pageNumber: block.pageNumber,
    slideNumber: block.slideNumber,
  };
  switch (block.type) {
    case "heading":
      base.level = block.level;
      break;
    case "image":
      base.assetId = block.assetId;
      base.relativePath = block.relativePath;
      base.analysisStatus = block.analysisStatus;
      base.confidence = block.confidence;
      base.visionSummary = block.visionSummary;
      base.extractedText = block.extractedText;
      break;
    case "table":
      base.caption = block.caption;
      break;
    case "formula":
      base.source = block.source;
      base.mathml = block.mathml;
      base.latex = block.latex;
      base.progId = block.progId;
      base.unparsedReason = block.unparsedReason;
      break;
    case "code":
      base.language = block.language;
      break;
    default:
      break;
  }
  return base as Prisma.InputJsonObject;
}

export function summarizeDocumentBlocks(blocks: readonly DocumentBlock[], pageCount = 0) {
  const pages = new Map<number, { charCount: number; blockCount: number }>();
  let formulaCount = 0;
  let imageCount = 0;
  let tableCount = 0;
  let charCount = 0;
  for (const block of blocks) {
    const page = pageOf(block).pageNumber;
    const current = pages.get(page) ?? { charCount: 0, blockCount: 0 };
    current.blockCount += 1;
    const chars = textOf(block)?.length ?? 0;
    current.charCount += chars;
    charCount += chars;
    pages.set(page, current);
    if (block.type === "formula") formulaCount += 1;
    if (block.type === "image") imageCount += 1;
    if (block.type === "table") tableCount += 1;
  }
  for (let page = 1; page <= pageCount; page += 1) {
    if (!pages.has(page)) pages.set(page, { charCount: 0, blockCount: 0 });
  }
  return {
    pageCount: pages.size,
    pageStats: pages,
    charCount,
    formulaCount,
    imageCount,
    tableCount,
  };
}

export async function persistDocumentStructure(
  input: PersistDocumentStructureInput,
  transaction?: Prisma.TransactionClient,
): Promise<{ pageCount: number; objectCount: number }> {
  const summary = summarizeDocumentBlocks(input.blocks, input.metadata.pageCount);
  const pageSnapshots = assembleDocumentPages(input.blocks);
  const pageSnapshotByNumber = new Map(pageSnapshots.map((page) => [page.pageNumber, page]));
  const emptyPages = [...summary.pageStats.entries()]
    .filter(([, stats]) => stats.charCount === 0)
    .map(([pageNumber]) => pageNumber);
  const structureReport = {
    pageCount: summary.pageCount,
    objectCount: input.blocks.length,
    charCount: summary.charCount,
    formulaCount: summary.formulaCount,
    imageCount: summary.imageCount,
    tableCount: summary.tableCount,
    emptyPages,
    pagesWithoutText: emptyPages.length,
    source: "block_tree",
  };
  const parseReport =
    input.metadata.parseReport && typeof input.metadata.parseReport === "object"
      ? { ...(input.metadata.parseReport as object), structure: structureReport }
      : { structure: structureReport };
  const pageIds = new Map<number, string>();
  let objectCount = 0;

  const write = async (tx: Prisma.TransactionClient) => {
    // Assign IDs before insertion so a 500-page document needs one page write.
    const pages = [...summary.pageStats].map(([pageNumber, stats]) => {
      const id = randomUUID();
      pageIds.set(pageNumber, id);
      return {
        id, parseRunId: input.parseRunId, fileAssetId: input.fileAssetId, pageNumber,
        pageLabel: pageNumber > 0 ? `第 ${pageNumber} 页` : "未分页",
        charCount: stats.charCount, blockCount: stats.blockCount,
        metadata: {
          source: "block_tree", rawText: pageSnapshotByNumber.get(pageNumber)?.rawText ?? "",
          emptyReason: stats.blockCount === 0 ? "no_objects" : pageSnapshotByNumber.get(pageNumber)?.emptyReason ?? null,
        },
      };
    });
    if (pages.length) await tx.documentPage.createMany({ data: pages });

    const objects = input.blocks.map((block, ordinal) => {
      const pageNumber = pageOf(block).pageNumber;
      objectCount += 1;
      return {
        parseRunId: input.parseRunId,
        pageId: pageIds.get(pageNumber),
        fileAssetId: input.fileAssetId,
        objectType: block.type === "page-break" ? "page_break" : block.type,
        ordinal,
        blockId: block.id,
        locator: {
          blockId: block.id,
          pageNumber,
          slideNumber: block.slideNumber,
          blockType: block.type,
        } as Prisma.InputJsonObject,
        contentHash: textOf(block) ? contentHash(textOf(block) as string) : null,
        text: textOf(block),
        metadata: metadataOf(block),
      };
    });
    if (objects.length) {
      await tx.documentObject.createMany({ data: objects });
    }

    await tx.documentParseRun.update({
      where: { id: input.parseRunId },
      data: {
        status: input.status ?? "completed",
        parser: input.metadata.parser,
        pipelineVersion: input.metadata.pipelineVersion,
        pageCount: summary.pageCount,
        objectCount: objects.length,
        formulaCount: summary.formulaCount,
        imageCount: summary.imageCount,
        tableCount: summary.tableCount,
        charCount: summary.charCount,
        parseReport: parseReport as Prisma.InputJsonValue,
        warnings: input.metadata.parseWarnings as unknown as Prisma.InputJsonValue,
        metadata: input.metadata as unknown as Prisma.InputJsonObject,
        completedAt: new Date(),
      },
    });
  };
  if (transaction) await write(transaction);
  else await prisma.$transaction(write);
  return { pageCount: summary.pageCount, objectCount };
}

export async function startDocumentParseRun(input: {
  id: string;
  fileAssetId: string;
  userId: string;
}) {
  return prisma.documentParseRun.create({
    data: {
      id: input.id,
      fileAssetId: input.fileAssetId,
      userId: input.userId,
      status: "running",
    },
  });
}

export async function failDocumentParseRun(input: {
  id: string;
  errorMessage: string;
}) {
  return prisma.documentParseRun.updateMany({
    where: { id: input.id, status: "running" },
    data: {
      status: "failed",
      errorMessage: input.errorMessage,
      completedAt: new Date(),
    },
  });
}
