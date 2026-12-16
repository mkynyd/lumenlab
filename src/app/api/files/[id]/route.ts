import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishFileText, refreshFileSearch } from "@/lib/files/publish-text";
import { isReadable } from "@/lib/files/import-status";
import { FILE_CATEGORIES } from "@/lib/file-categories";
import { fallbackIndexMetadata } from "@/lib/rag/project-index";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { deleteFileAsset } from "@/lib/files/delete-file-asset";
import { textEditVersion } from "@/lib/files/content-fingerprint";
import { PIPELINE_VERSION } from "@/lib/document-pipeline/version";

const updateFileSchema = z
  .object({
    textContent: z.string().max(500000).refine(value => value.trim().length > 0).optional(),
    baseVersion: z.string().max(90).optional(),
    category: z.enum(FILE_CATEGORIES).nullable().optional(),
  })
  .refine((value) => value.textContent !== undefined || value.category !== undefined, {
    message: "没有可更新的内容",
  });

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }
  const { id } = await params;
  // AI 整理内容可能和正文一样大，只有明确要看时才单独取一次。
  const includeEnhanced =
    new URL(request.url).searchParams.get("include") === "enhanced";

  const file = await prisma.fileAsset.findFirst({
    where: { id, userId: session.user.id },
    select: {
      id: true,
      filename: true,
      originalName: true,
      mimeType: true,
      size: true,
      textContent: true,
      enhancedContent: includeEnhanced,
      enhancementStatus: true,
      processingMetadata: true,
      status: true,
      category: true,
      categoryConfidence: true,
      projectId: true,
      project: { select: { name: true } },
      createdAt: true,
      updatedAt: true,
      resources: { select: { id: true, relativePath: true } },
    },
  });

  if (!file) {
    return NextResponse.json({ error: "文件不存在" }, { status: 404 });
  }

  return NextResponse.json({
    file: {
      id: file.id,
      filename: file.filename,
      originalName: file.originalName,
      mimeType: file.mimeType,
      size: file.size,
      textContent: file.textContent,
      enhancementStatus: file.enhancementStatus,
      // stale 表示 AI 整理结果比正文旧，但仍是有内容的。
      hasEnhancedContent: ["enhanced", "stale"].includes(file.enhancementStatus),
      baseVersion: textEditVersion(file.textContent ?? ""),
      ...(includeEnhanced ? { enhancedContent: file.enhancedContent ?? null } : {}),
      processingMetadata: file.processingMetadata,
      status: file.status,
      category: file.category,
      categoryConfidence: file.categoryConfidence,
      projectId: file.projectId,
      projectName: file.project?.name ?? null,
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
      resources: file.resources.map((resource) => ({
        id: resource.id,
        relativePath: resource.relativePath,
      })),
    },
  });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }
  const { id } = await params;
  const file = await prisma.fileAsset.findFirst({
    where: { id, userId: session.user.id },
  });
  if (!file) {
    return NextResponse.json({ error: "文件不存在" }, { status: 404 });
  }
  const parsed = updateFileSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { textContent, category, baseVersion } = parsed.data;
  const categoryData = category !== undefined ? { category, categoryConfidence: null } : {};
  if (textContent === undefined) {
    await prisma.fileAsset.update({ where: { id, userId: session.user.id }, data: categoryData });
    await refreshFileSearch(file);
    return NextResponse.json({ success: true, enhancementStatus: file.enhancementStatus });
  }
  if (!isReadable(file)) {
    return NextResponse.json({ error: "只有已解析文件可以修订解析内容" }, { status: 400 });
  }
  const conflict = () => NextResponse.json({
    error: "正文已有更新，草稿仍在。请先复制修订内容，再重新打开资料核对。",
  }, { status: 409 });
  if (baseVersion && baseVersion !== textEditVersion(file.textContent ?? "")) return conflict();

  const enhancementStatus = file.enhancedContent ? "stale" : "none";
  const previous = file.processingMetadata;
  try {
    const saved = await publishFileText({
      file, content: textContent,
      version: { correctedAt: new Date().toISOString(), updatedAt: file.updatedAt },
      data: { textContent, enhancementStatus, ...categoryData },
      metadata: {
        ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}),
        ...fallbackIndexMetadata({ filename: file.originalName, content: textContent }),
        pipelineVersion: PIPELINE_VERSION,
      },
    });
    if (!saved) return conflict();
    return NextResponse.json({ success: true, enhancementStatus });
  } catch {
    return NextResponse.json({ error: "无法确认修订已保存，草稿仍在，请稍后核对。" }, { status: 503 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }
  const { id } = await params;

  const result = await deleteFileAsset({
    fileAssetId: id,
    userId: session.user.id,
  });

  if (!result.deleted) {
    if (result.error === "NOT_FOUND") {
      return NextResponse.json({ error: "文件不存在" }, { status: 404 });
    }
    logger.error("删除文件失败", { fileId: id, error: result.error });
    return NextResponse.json(
      { error: result.error || "删除文件失败" },
      { status: 500 }
    );
  }

  return NextResponse.json({ success: true });
}
