import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseFileAsset } from "@/lib/files/parse-job";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }
  const userId = session.user.id;
  const { id } = await params;

  const file = await prisma.fileAsset.findFirst({
    where: { id, userId },
    select: { id: true, projectId: true, mimeType: true },
  });
  if (!file) {
    return NextResponse.json({ error: "文件不存在" }, { status: 404 });
  }
  if (file.mimeType.startsWith("video/")) {
    return NextResponse.json({ error: "项目仅保存视频原件。请在对话中添加视频附件。" }, { status: 400 });
  }
  // Standalone attachments remain direct media. Project images can retry OCR.
  if (!file.projectId && file.mimeType.startsWith("image/")) {
    return NextResponse.json({
      file: {
        id: file.id,
        status: "parsed",
        hasTextContent: false,
        parser: "direct-image",
        truncated: false,
      },
    });
  }

  try {
    const result = await parseFileAsset({ userId, fileId: file.id });
    const metadata =
      result.metadata && typeof result.metadata === "object" && !Array.isArray(result.metadata)
        ? (result.metadata as Record<string, unknown>)
        : {};
    return NextResponse.json({
      file: {
        id: file.id,
        status: result.status,
        retained: result.status !== "failed" && typeof metadata.parseError === "string",
        hasTextContent: result.hasTextContent,
        parser: typeof metadata.parser === "string" ? metadata.parser : null,
        truncated:
          "truncated" in metadata
            ? Boolean(metadata.truncated)
            : false,
      },
    });
  } catch {
    return NextResponse.json({ error: "文件解析失败，请稍后重试" }, { status: 502 });
  }
}
