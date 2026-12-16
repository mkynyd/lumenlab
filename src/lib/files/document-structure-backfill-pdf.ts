import path from "node:path";

/** Extract only the native text layer. The array index + 1 is always the physical page. */
export async function extractOfflinePdfPages(
  data: Buffer,
  onPage?: (current: number, total: number) => Promise<void>,
): Promise<string[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const assets = path.join(process.cwd(), "public/pdfjs");
  const task = getDocument({
    data: new Uint8Array(data),
    cMapUrl: path.join(assets, "cmaps") + path.sep,
    cMapPacked: true,
    standardFontDataUrl: path.join(assets, "standard_fonts") + path.sep,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 2000) throw new RangeError("pdf_page_limit");
    const pages: string[] = [];
    let chars = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      try {
        const { items } = await page.getTextContent();
        const text = items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")
          .join("").trim();
        chars += text.length;
        if (chars > 5_000_000) throw new RangeError("pdf_text_limit");
        pages.push(text);
        await onPage?.(n, doc.numPages);
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
