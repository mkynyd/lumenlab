import { prisma } from "@/lib/db";
import { isReadable } from "@/lib/files/import-status";

export async function loadMaterialAvailability(userId: string, projectId: string, selectedFileIds: readonly string[]) {
  const groups = await prisma.fileAsset.groupBy({
    by: ["status"],
    where: { userId, projectId, ...(selectedFileIds.length ? { id: { in: [...selectedFileIds] } } : {}) },
    _count: { _all: true },
  });
  const total = selectedFileIds.length || groups.reduce((n, g) => n + g._count._all, 0);
  const ready = groups.filter(isReadable).reduce((n, g) => n + g._count._all, 0);
  const partial = groups.filter(g => g.status !== "parsed" && isReadable(g)).reduce((n, g) => n + g._count._all, 0);
  const stored = groups.find(g => g.status === "stored")?._count._all ?? 0;
  return { total, ready, partial, stored, selected: selectedFileIds.length > 0 };
}

export function availabilityNotice(scope: Awaited<ReturnType<typeof loadMaterialAvailability>>) {
  const { total, ready, partial, stored, selected } = scope;
  const label = selected ? "选中资料" : "项目资料";
  return [
    `${label}共 ${total} 份，当前可读 ${ready} 份。`,
    partial ? `其中 ${partial} 份仅部分可读。` : "",
    stored ? `${stored} 份仅保存原件，不参与检索，不要把它们作为证据。` : "",
    ready + stored < total ? `另有 ${total - ready - stored} 份暂不可读。请在回答中注明可读范围，未命中时只说明在可读资料中未找到，不能推断其余资料中没有。不要调用工具读取未就绪的文件，也不要将它们的文件名作为证据。` : "",
    selected ? "仅在用户选中的范围内回答资料问题。" : "",
    "可读数量不代表实际读过的数量，不得编造出处。",
  ].join("");
}
