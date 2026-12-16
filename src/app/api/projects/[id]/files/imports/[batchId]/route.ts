import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { controlImport } from "@/lib/document-pipeline/import-queue";
import { startImportBatch } from "@/lib/document-pipeline/job-runner";
import { projectFileSelect, projectFileSummary } from "@/lib/files/project-import";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; batchId: string }> }) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const { id: projectId, batchId } = await params;
  const body = await request.json().catch(() => null);
  if (body?.action !== "stop" && body?.action !== "resume") {
    return NextResponse.json({ error: "无效的导入操作" }, { status: 400 });
  }
  const result = await controlImport({ userId, projectId, batchId, action: body.action });
  if (!result) return NextResponse.json({ error: "未找到这批资料" }, { status: 404 });
  if (result === "stopping") return NextResponse.json({ error: "正在停止，请稍后继续" }, { status: 409 });
  if (body.action === "resume") startImportBatch(batchId);
  const files = await prisma.fileAsset.findMany({
    where: { userId, projectId, importBatchId: batchId },
    select: projectFileSelect, orderBy: { importIndex: "asc" },
  });
  return NextResponse.json({ files: files.map(projectFileSummary) });
}
