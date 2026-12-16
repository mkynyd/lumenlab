import { z } from "zod";

const SOURCE_LIMIT = 40 * 1024 * 1024;
const IMAGE_LIMIT = 4 * 1024 * 1024;
const regionInput = z.object({
  x: z.number().min(0).max(99), y: z.number().min(0).max(99),
  width: z.number().min(1).max(100), height: z.number().min(1).max(100),
}).strict().refine(r => r.x + r.width <= 100 && r.y + r.height <= 100);

export function visualRegion(value: unknown) {
  if (value == null) return undefined;
  const region = regionInput.safeParse(value);
  if (!region.success) throw new Error("局部范围应在原图内，位置和宽高用 0 到 100 的百分数表示");
  return region.data;
}

type Region = ReturnType<typeof visualRegion>;
const attachment = (data: Buffer, name: string, mimeType: string) => ({
  name, mimeType, size: data.length, data,
});

/** Never replace a diagram with a crop. Send the unaltered view first, and
 * when requested, a magnified, contrast-adjusted detail of the same source. */
export async function visualInput(data: Buffer, region: Region) {
  if (!data.length || data.length > SOURCE_LIMIT) throw new Error("图像大小超出视觉读取限制");
  const { default: sharp } = await import("sharp");
  const image = sharp(data, { limitInputPixels: 40_000_000 });
  const meta = await image.metadata();
  if (!["png", "jpeg", "webp"].includes(meta.format)) throw new Error("不支持的资料图片格式");
  const { width, height } = meta.autoOrient;
  const original = image.autoOrient().flatten({ background: "white" });
  const plain = data.length <= IMAGE_LIMIT && Math.max(width, height) <= 2400 &&
    (!meta.orientation || meta.orientation === 1);
  const full = plain
    ? attachment(data, `source.${meta.format}`, `image/${meta.format}`)
    : attachment(await original.clone().resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90 }).toBuffer(), "source.jpg", "image/jpeg");
  if (full.size > IMAGE_LIMIT) throw new Error("图像大小超出视觉读取限制");
  if (!region) return [full];

  const left = Math.floor(region.x * width / 100);
  const top = Math.floor(region.y * height / 100);
  const area = {
    left, top,
    width: Math.min(width, Math.ceil((region.x + region.width) * width / 100)) - left,
    height: Math.min(height, Math.ceil((region.y + region.height) * height / 100)) - top,
  };
  if (Math.min(area.width, area.height) < 8) throw new Error("局部范围过小，请扩大选区");
  const edge = Math.min(1600, 3 * Math.max(area.width, area.height));
  const detail = await original.clone().extract(area).resize(edge, edge, { fit: "inside" })
    .normalize().jpeg({ quality: 94 }).toBuffer();
  if (detail.length > IMAGE_LIMIT) throw new Error("局部图像大小超出视觉读取限制");
  return [full, attachment(detail, "detail.jpg", "image/jpeg")];
}
