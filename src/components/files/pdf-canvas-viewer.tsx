"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import type { TableCellCitation, TableEvidence } from "@/lib/files/table-citation";
import { fetchJson } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { locateCell } from "./pdf-cell-marks";
import { TableExcerpt } from "./table-excerpt";

interface ViewerProps {
  url: string;
  title: string;
  onViewParsed?: () => void;
  citation?: { fileId: string; key: string };
}

type Marks = ReturnType<typeof locateCell>;

function looksBlank(canvas: HTMLCanvasElement) {
  // Check a small thumbnail. Sparse title pages are valid and a single blank
  // page says nothing about the font support of an entire book.
  const sample = document.createElement("canvas");
  sample.width = 160;
  sample.height = 200;
  const ctx = sample.getContext("2d");
  if (!ctx) return false;
  ctx.drawImage(canvas, 0, 0, sample.width, sample.height);
  const { data } = ctx.getImageData(0, 0, sample.width, sample.height);
  for (let i = 0; i < data.length; i += 4) {
    if (Math.min(data[i], data[i + 1], data[i + 2]) < 224) return false;
  }
  return true;
}

function PageCanvas({ pdf, index, title, cell, onViewParsed, onLocate }: {
  pdf: PDFDocumentProxy; index: number; title: string;
  cell?: TableCellCitation; onViewParsed?: () => void; onLocate: (top: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [marks, setMarks] = useState<Marks>();
  const [warning, setWarning] = useState("");
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    void (async () => {
      const page = await pdf.getPage(index);
      if (cancelled) return;
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(2.5, Math.max(1.5, canvas.clientWidth * window.devicePixelRatio / size.width),
        Math.sqrt(5_000_000 / (size.width * size.height)), 8192 / Math.max(size.width, size.height));
      const viewport = page.getViewport({ scale });
      const parent = canvas.parentElement;
      if (parent) parent.style.aspectRatio = `${size.width}/${size.height}`;
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      task = page.render({ canvas, viewport });
      await task.promise;
      if (cancelled) return;
      if (looksBlank(canvas)) {
        setWarning("此页几乎空白，可核对解析内容。");
      }
      if (cell) {
        const position = await page.getTextContent().then(content => locateCell(content.items, viewport, cell)).catch(() => null);
        if (cancelled) return;
        setMarks(position);
        if (position) onLocate(position.row.top);
      }
    })().catch(() => {
      if (!cancelled) setWarning("此页无法显示，可下载原件或查看解析内容。");
    });
    return () => {
      cancelled = true;
      task?.cancel();
      canvas.width = canvas.height = 0;
    };
  }, [pdf, index, cell, onLocate]);

  return (
    <>
      <canvas ref={ref} aria-label={`${title} 第 ${index} 页`} className="absolute inset-0 size-full rounded-md bg-white" />
      {marks && (["row", "value"] as const).map(kind => {
        const box = marks[kind];
        return <span key={kind} data-pdf-mark={kind} aria-hidden
          className="pointer-events-none absolute rounded-[3px] bg-amber-300/55 mix-blend-multiply ring-1 ring-inset ring-amber-600/60"
          style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }} />;
      })}
      {(warning || marks === null) && (
        <div role="status" className="absolute inset-x-2 top-2 rounded-md bg-[var(--color-panel)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">
          {warning || "未能准确定位原件中的文字，请对照表格和原页。"}
          {warning && onViewParsed && <button type="button" onClick={onViewParsed} className="ml-2 underline underline-offset-2">查看解析内容</button>}
        </div>
      )}
    </>
  );
}

function DocumentPages({ pdf, title, onViewParsed, evidence, ratio }: {
  pdf: PDFDocumentProxy; title: string; onViewParsed?: () => void; evidence?: TableEvidence; ratio: number;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => new Set([evidence?.cell.page ?? 1]));
  const focusPending = useRef(Boolean(evidence));
  const jump = useCallback((page: number, focus: boolean) => {
    const container = viewport.current;
    const target = container?.querySelector<HTMLElement>(`[data-pdf-page="${page}"]`);
    if (!container || !target) return;
    const mark = focus ? target.querySelector<HTMLElement>("[data-pdf-mark=row]") : null;
    focusPending.current = focus && !mark;
    const offset = mark ? Math.max(0, mark.offsetTop - container.clientHeight * 0.30) : 0;
    container.scrollTop = target.offsetTop + offset;
  }, []);
  const locate = useCallback((top: number) => {
    if (!focusPending.current || !evidence || !viewport.current) return;
    const target = viewport.current.querySelector<HTMLElement>(`[data-pdf-page="${evidence.cell.page}"]`);
    if (target) {
      viewport.current.scrollTop = target.offsetTop + Math.max(0,
        target.offsetHeight * top / 100 - viewport.current.clientHeight * 0.30);
    }
    focusPending.current = false;
  }, [evidence]);

  useEffect(() => {
    const container = viewport.current;
    if (!container) return;
    if (evidence) jump(evidence.cell.page, true);
    const observer = new IntersectionObserver(entries => {
      setVisible(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.pdfPage);
          if (entry.isIntersecting) next.add(index);
          else next.delete(index);
        }
        return next;
      });
    }, { root: evidence ? container : null, rootMargin: "600px 0px" });
    for (const page of container.querySelectorAll("[data-pdf-page]")) observer.observe(page);
    return () => observer.disconnect();
  }, [jump, evidence]);

  return (
    <div className={cn(evidence && "grid h-full min-h-0 grid-rows-[minmax(0,auto)_minmax(44%,1fr)] gap-3 md:grid-cols-[minmax(0,1fr)_minmax(15rem,28%)] md:grid-rows-1 md:gap-5")}>
      {evidence && <TableExcerpt evidence={evidence} onJump={jump} />}
      <div ref={viewport} aria-label="PDF 原件" tabIndex={evidence ? 0 : undefined}
        className={cn("relative min-w-0 space-y-3", evidence && "min-h-0 overflow-auto rounded-md bg-[var(--color-project-control)] md:col-start-1 md:row-start-1")}>
        {Array.from({ length: pdf.numPages }, (_, i) => (
          <div key={i} data-pdf-page={i + 1} className="relative w-full overflow-hidden rounded-md bg-white"
            style={{ aspectRatio: ratio }}>
            {visible.has(i + 1) && (
              <PageCanvas pdf={pdf} title={title} index={i + 1} onViewParsed={onViewParsed}
                cell={i + 1 === evidence?.cell.page ? evidence.cell : undefined} onLocate={locate} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function PdfDocument({ url, title, onViewParsed, citation }: ViewerProps) {
  const [loaded, setLoaded] = useState<{ pdf: PDFDocumentProxy; ratio: number }>();
  const [error, setError] = useState(false);
  const evidence = useQuery({
    queryKey: ["file-evidence", citation?.fileId, citation?.key],
    queryFn: ({ signal }) => fetchJson<TableEvidence>(
      `/api/files/${encodeURIComponent(citation!.fileId)}/evidence?cell=${encodeURIComponent(citation!.key)}`, { signal }),
    enabled: Boolean(citation), retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    void (async () => {
      const pdfjs = await import("pdfjs-dist");
      if (!active) return;
      pdfjs.GlobalWorkerOptions.workerSrc = `/pdfjs/pdf.worker.js?v=${pdfjs.version}`;
      task = pdfjs.getDocument({ url });
      const pdf = await task.promise;
      const size = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (active) setLoaded({ pdf, ratio: size.width / size.height });
    })().catch(() => { if (active) setError(true); });
    return () => {
      active = false;
      void task?.destroy().catch(() => {});
    };
  }, [url]);

  if (error) return <p role="status" className="py-12 text-center text-sm">这份 PDF 无法在线渲染，可下载原件查看。</p>;
  if (!loaded || (citation && evidence.isPending)) {
    return <p role="status" className="py-12 text-center text-sm text-[var(--color-text-secondary)]">正在渲染原件…</p>;
  }
  return (
    <>
      {citation && evidence.isError && <p role="status" className="mb-3 text-sm text-[var(--color-text-secondary)]">无法核对这处引用，资料可能已更新。原件从第一页显示。</p>}
      <DocumentPages {...loaded} title={title} onViewParsed={onViewParsed} evidence={evidence.data} />
    </>
  );
}

export function PdfCanvasViewer(props: ViewerProps) {
  return <PdfDocument key={`${props.url}/${props.citation?.key ?? ""}`} {...props} />;
}
