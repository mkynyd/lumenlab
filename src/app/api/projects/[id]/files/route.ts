import { projectFileOrder } from "@/lib/files/import-status";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { randomUUID } from "node:crypto";
import { startImportBatch } from "@/lib/document-pipeline/job-runner";
import { findSavedImport, ImportConflict, projectFileSelect, projectFileSummary, saveProjectImport } from "@/lib/files/project-import";
import { FILE_CATEGORIES, type FileCategory } from "@/lib/file-categories";
import { logger } from "@/lib/logger";
import { checkRateLimit, RateLimits } from "@/lib/rate-limit";
import { validateUploadBatch } from "@/lib/files/allowed-extensions";

function isFileCategory(value: unknown): value is FileCategory {
  return (
    typeof value === "string" &&
    (FILE_CATEGORIES as readonly string[]).includes(value)
  );
}

function isUploadFile(value: unknown): value is File {
  return Boolean(
    value &&
      typeof value === "object" &&
      "name" in value &&
      typeof (value as { name?: unknown }).name === "string" &&
      "size" in value &&
      typeof (value as { size?: unknown }).size === "number" &&
      "arrayBuffer" in value &&
      typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function"
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }
  const { id: projectId } = await params;

  // Verify project ownership
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: session.user.id },
  });
  if (!project) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  }

  const requestId = new URL(request.url).searchParams.get("importId");
  if (requestId) {
    const result = await findSavedImport(session.user.id, projectId, requestId);
    return result ? NextResponse.json(result) : NextResponse.json({ error: "尚未收到这批资料" }, { status: 404 });
  }
  const files = await prisma.fileAsset.findMany({
    where: { projectId, userId: session.user.id },
    orderBy: projectFileOrder(),
    select: projectFileSelect,
  });

  return NextResponse.json({ files: files.map(projectFileSummary) });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }

  const { allowed } = await checkRateLimit(
    `file-upload:${session.user.id}`,
    RateLimits.FILE_UPLOAD.max,
    RateLimits.FILE_UPLOAD.window
  );
  if (!allowed) {
    return NextResponse.json(
      { error: "上传请求太频繁，请稍后重试" },
      { status: 429 }
    );
  }

  const { id: projectId } = await params;

  // Verify project ownership
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: session.user.id },
  });
  if (!project) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  }

  try {
    const formData = await request.formData();

    // Support both "files" (batch) and "file" (single backward compat)
    let rawFiles = formData.getAll("files") as File[];
    if (rawFiles.length === 0) {
      const single = formData.get("file") as File | null;
      if (single) rawFiles = [single];
    }

    if (rawFiles.length === 0) {
      return NextResponse.json({ error: "请选择文件" }, { status: 400 });
    }

    if (!rawFiles.every(isUploadFile)) {
      return NextResponse.json({ error: "无效的文件" }, { status: 400 });
    }
    const batchCheck = validateUploadBatch(rawFiles);
    if (!batchCheck.ok) {
      return NextResponse.json({ error: batchCheck.error }, { status: 400 });
    }

    // 模态窗口 step1 选定的文件分类,会写入每条 FileAsset。
    const categoryField = formData.get("category");
    const pendingCategory: FileCategory | null = isFileCategory(categoryField)
      ? categoryField
      : null;
    if (!pendingCategory) {
      return NextResponse.json(
        { error: "请先选择文件分类后再上传" },
        { status: 400 }
      );
    }

    const requestId = formData.get("importId") ?? request.headers?.get("Idempotency-Key") ?? randomUUID();
    if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(requestId)) {
      return NextResponse.json({ error: "无效的导入标识" }, { status: 400 });
    }
    const result = await saveProjectImport({
      userId: session.user.id, projectId, files: rawFiles, category: pendingCategory, requestId,
    });
    if (result.files.length) startImportBatch(result.importBatchId);
    return NextResponse.json(result, { status: result.files.length ? (result.replayed ? 200 : 201) : 400 });
  } catch (err) {
    if (err instanceof ImportConflict) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    logger.error("项目资料上传失败", { projectId });
    return NextResponse.json(
      { error: "文件上传失败，请稍后重试" },
      { status: 500 }
    );
  }
}
