/**
 * 项目图片 → 最终多模态模型上下文（任务 05.3—05.5，08.2 统一引用合同）。
 *
 * 全部活跃模型都能看图。问答时不以索引转写代替原图，直接把原图作为
 * input_image 附件交给用户所选模型。媒体引用合同见 `media-ref.ts`：
 * 平台资源 ID + 版本定位（contentHash/fingerprint）+ mimeType + 对象位置 +
 * 原始顺序；字节读取与数量/字节预算由共享 loader 统一执行，项目图片与
 * 消息附件（任务 08）共用同一条输入组装路径。
 */
import { mentionsFile, namedFileCount } from "@/lib/files/named-file";
import { projectFileOrder, READABLE_STATUSES } from "@/lib/files/import-status";
import type { AgentSource } from "@/lib/agent/sources";
import { prisma } from "@/lib/db";
import type { ServerFileAttachment } from "@/lib/chat/router";
import {
  MAX_AUTO_MEDIA_IMAGES,
  MAX_MEDIA_BYTES,
  MAX_MEDIA_IMAGES,
  loadMediaRefsWithinBudget,
  type MediaRef,
} from "@/lib/agent/context/media-ref";

/** 显式选中的图片单次请求上限；超出部分在覆盖说明中指明。 */
export const MAX_SELECTED_PROJECT_IMAGES = MAX_MEDIA_IMAGES;
/** 未显式选择时自动携带的候选上限；超出提示缩小范围，不恢复后台 OCR。 */
export const MAX_AUTO_PROJECT_IMAGES = MAX_AUTO_MEDIA_IMAGES;
/** 单次请求图片总字节预算。 */
export const MAX_PROJECT_IMAGES_BYTES = MAX_MEDIA_BYTES;

export interface ProjectImageAsset {
  id: string;
  originalName: string;
  mimeType: string;
  storageProvider: string;
  storagePath: string;
}

export interface ProjectMediaContext {
  sources: AgentSource[];
  attachments: ServerFileAttachment[];
  /** 进入提示词的覆盖范围说明（哪些图片被携带/哪些被截断）。 */
  coverageNote: string | null;
  // Only set when a unique exact filename was requested and actually loaded.
  namedImage?: string;
}

function extensionKeywords(name: string): string[] {
  const base = name.replace(/\.[a-z0-9]+$/i, "").toLowerCase();
  return base
    .split(/[\s_\-.]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function promptMentionsAsset(prompt: string, assetName: string): boolean {
  const lowered = prompt.toLowerCase();
  return extensionKeywords(assetName).some(
    (token) => !/^\d+$/.test(token) && lowered.includes(token)
  );
}

/** 按顺序加载图片资产，尊重字节预算；返回附件与未加载清单。 */
async function loadWithinBudget(
  assets: ProjectImageAsset[],
  budget: { maxCount?: number; maxBytes?: number }
) {
  // 数量上限由调用方在挑选候选时应用，这里只负责字节预算与读取失败。
  const { attachments, loadedIds, missed } = await loadMediaRefsWithinBudget(assets.map(toProjectMediaRef), {
    maxCount: Math.min(assets.length, budget.maxCount ?? MAX_MEDIA_IMAGES),
    maxBytes: budget.maxBytes,
  });
  const sources: AgentSource[] = attachments.map((attachment, i) => ({
    type: "project_file",
    fileId: loadedIds[i],
    title: attachment.name,
  }));
  return { attachments, sources, missed };
}

function toProjectMediaRef(asset: ProjectImageAsset): MediaRef {
  return {
    source: "project-file",
    id: asset.id,
    originalName: asset.originalName,
    mimeType: asset.mimeType,
    storageProvider: asset.storageProvider,
    storagePath: asset.storagePath,
  };
}

function buildCoverageNote(options: {
  included: number;
  missed: string[];
  autoMode: boolean;
}): string | null {
  const { included, missed, autoMode } = options;
  if (missed.length === 0 && included === 0 && !autoMode) return null;
  const parts: string[] = [];
  if (included > 0) {
    parts.push(
      autoMode
        ? `本次自动携带了 ${included} 张项目图片（未逐张确认，基于文件名与问题匹配或少量候选直接附带）。`
        : `本次携带了你选中的 ${included} 张项目图片原图。`
    );
  }
  if (missed.length > 0) {
    parts.push(
      `以下 ${missed.length} 张图片因未匹配、预算限制或读取失败未随本次请求携带：${missed
        .slice(0, 8)
        .join("、")}${missed.length > 8 ? "等" : ""}。请缩小选中范围或分批提问。`
    );
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * 汇总本次请求应携带的项目图片：
 * 1) 显式选中的图片无条件进入（上限内），且已由 ContextAssembler 完成归属校验；
 * 2) 未选文件时按文件名/用户描述匹配少量候选，不做图像语义检索；
 * 3) 项目整库快捷任务把图片纳入覆盖范围并显式说明，不静默忽略。
 */
export async function resolveProjectMediaContext(input: {
  userId: string;
  projectId: string;
  selectedFiles: Array<{ id: string; originalName: string; mimeType: string }>;
  prompt: string;
  includeProjectImages: boolean;
  wholeCorpus: boolean;
  maxCount?: number;
  maxBytes?: number;
}): Promise<ProjectMediaContext> {
  if (input.selectedFiles.length > 0) {
    const images = input.selectedFiles.filter(file => file.mimeType.startsWith("image/"));
    if (!images.length) return { attachments: [], sources: [], coverageNote: null };
    const selectedImages = images.slice(0, MAX_SELECTED_PROJECT_IMAGES);
    const assets = await prisma.fileAsset.findMany({
      where: {
        id: { in: selectedImages.map((file) => file.id) },
        userId: input.userId,
        projectId: input.projectId,
        mimeType: { startsWith: "image/" },
        status: { in: READABLE_STATUSES },
      },
      select: {
        id: true,
        originalName: true,
        mimeType: true,
        storageProvider: true,
        storagePath: true,
      },
    });
    const byId = new Map(assets.map(asset => [asset.id, asset]));
    const ordered = selectedImages.flatMap(file => byId.get(file.id) ?? []);
    const { attachments, sources, missed } = await loadWithinBudget(ordered, input);
    const missedNames = [
      ...missed,
      ...selectedImages.filter(file => !byId.has(file.id)).map(file => file.originalName),
      ...images.slice(MAX_SELECTED_PROJECT_IMAGES).map(file => file.originalName),
    ];
    return {
      attachments,
      sources,
      coverageNote: buildCoverageNote({
        included: attachments.length,
        missed: missedNames,
        autoMode: false,
      }),
    };
  }

  if (!input.includeProjectImages && !input.wholeCorpus) {
    return { attachments: [], sources: [], coverageNote: null };
  }

  const projectImages = await prisma.fileAsset.findMany({
    where: {
      projectId: input.projectId,
      userId: input.userId,
      mimeType: { startsWith: "image/" },
      status: { in: READABLE_STATUSES },
    },
    select: {
      id: true,
      originalName: true,
      mimeType: true,
      storageProvider: true,
      storagePath: true,
    },
    orderBy: projectFileOrder("asc"),
  });
  if (projectImages.length === 0) {
    return { attachments: [], sources: [], coverageNote: null };
  }

  const prompt = input.prompt.normalize("NFC").toLowerCase();
  const exact = input.wholeCorpus ? [] : projectImages.filter(asset => mentionsFile(prompt, asset.originalName));
  const namesRequested = namedFileCount(prompt, "image");
  const autoMode = true;
  let candidates = projectImages;
  if (!input.wholeCorpus && namesRequested) {
    // A misspelling must not silently replace a named file with another image.
    if (exact.length !== namesRequested || new Set(exact.map(asset => asset.originalName.normalize("NFC").toLowerCase())).size !== exact.length) {
      return {
        attachments: [], sources: [],
        coverageNote: "点名的原图尚未就绪、不在当前范围内或存在同名版本。请先明确选中原图，不能用其他图片代替。",
      };
    }
    candidates = exact;
  } else if (!input.wholeCorpus) {
    const mentioned = projectImages.filter(asset => promptMentionsAsset(prompt, asset.originalName));
    if (mentioned.length || projectImages.length > MAX_AUTO_PROJECT_IMAGES) candidates = mentioned;
  }
  candidates = candidates.slice(0, MAX_AUTO_PROJECT_IMAGES);

  const { attachments, sources, missed } = await loadWithinBudget(candidates, input);
  if (namesRequested === 1 && exact.length === 1 && attachments.length === 1) {
    return {
      attachments, sources, namedImage: exact[0].originalName,
      coverageNote: "本轮仅附上提问中点名的项目原图。直接核对原图中的文字、箭头和位置关系。",
    };
  }
  const candidateIds = new Set(candidates.map(asset => asset.id));
  const missedNames = [
    ...missed,
    ...projectImages.filter(asset => !candidateIds.has(asset.id)).map(asset => asset.originalName),
  ];
  return {
    attachments,
    sources,
    coverageNote: buildCoverageNote({
      included: attachments.length,
      missed: missedNames,
      autoMode,
    }),
  };
}
