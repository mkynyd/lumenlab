import { auth } from "@/lib/auth";
import { CELL_KEY } from "@/lib/files/table-citation";
import { resolveTableCell } from "@/lib/rag/table-lookup";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "请先登录" }, { status: 401 });
  const key = new URL(request.url).searchParams.get("cell");
  if (!key || !CELL_KEY.test(key)) return Response.json({ error: "引用格式有误" }, { status: 400 });
  const { id } = await params;
  const evidence = await resolveTableCell(session.user.id, id, key);
  if (!evidence) return Response.json({ error: "原始表格不可用，资料可能已更新。" }, { status: 404 });
  return Response.json(evidence, { headers: { "Cache-Control": "private, no-store" } });
}
