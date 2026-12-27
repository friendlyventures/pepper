/// <reference lib="esnext.typedarrays" />
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

// Only rasterized page pixels enter the DOM. No iframe, scripts, interactive
// form fields, links or network loaders from the document are installed.
export function PdfPages({ data }: { data: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    const fail = () => { if (active) setFailed(true); };
    const timeout = setTimeout(fail, 20_000);
    async function load() {
      const { PDFWorker, getDocument } = await import('pdfjs-dist');
      if (!active) return;
      const bytes = Uint8Array.fromBase64(data);
      if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw Error();
      const port = new Worker(new URL('./pdfWorker.ts', import.meta.url), { type: 'module' });
      port.onerror = fail;
      const worker = PDFWorker.create({ port });
      dispose = () => { worker.destroy(); port.terminate(); };
      const task = getDocument({
        worker, data: bytes, enableXfa: false, useWasm: false, useWorkerFetch: false,
        disableWorkerRendering: true, disableAutoFetch: true, disableFontFace: true, useSystemFonts: true,
        maxImageSize: 16_000_000, canvasMaxAreaInBytes: 32_000_000,
      });
      const stop = dispose;
      dispose = () => {
        const deadline = setTimeout(stop, 500);
        void task.destroy().catch(() => {}).finally(() => { clearTimeout(deadline); stop(); });
      };
      const document = await task.promise;
      clearTimeout(timeout);
      if (active) setPdf(document);
    }
    if (!failed) void load().catch(fail);
    return () => { active = false; clearTimeout(timeout); dispose?.(); };
  }, [data, failed]);

  useEffect(() => {
    const el = canvas.current;
    if (!pdf || !el || failed) return;
    let active = true;
    let render: RenderTask | undefined;
    let current: PDFPageProxy | undefined;
    const timeout = setTimeout(() => setFailed(true), 20_000);
    async function show(pdf: PDFDocumentProxy, canvas: HTMLCanvasElement) {
      const sheet = await pdf.getPage(page);
      if (!active) return;
      current = sheet;
      const { width, height } = sheet.getViewport({ scale: 1 });
      const scale = Math.min(2048 / width, 3072 / height);
      if (!Number.isFinite(scale) || scale <= 0) throw Error();
      const viewport = sheet.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      // AnnotationMode.DISABLE. Keep PDF.js out of the initial app bundle.
      render = sheet.render({ canvas, viewport, annotationMode: 0 });
      await render.promise;
      clearTimeout(timeout);
      if (active) {
        canvas.parentElement?.scrollTo(0, 0);
        setShown(page);
      }
    }
    void show(pdf, el).catch(() => { if (active) setFailed(true); });
    return () => { active = false; clearTimeout(timeout); render?.cancel(); current?.cleanup(); };
  }, [pdf, page, failed]);

  if (failed) return <div role="alert">Preview unavailable</div>;
  const pages = pdf?.numPages ?? 1;
  return <div className="pdf-pages" onKeyDown={event => {
    if (event.key === 'ArrowLeft' && page > 1) setPage(page - 1);
    if (event.key === 'ArrowRight' && page < pages) setPage(page + 1);
  }}>
    <div className="pdf-viewport" tabIndex={0}>
      <canvas ref={canvas} style={{ width: zoom * 100 + '%', visibility: shown === page ? 'visible' : 'hidden' }}
        aria-label={'Page ' + page} role="img"/>
      {shown !== page && <span role="status">Loading…</span>}
    </div>
    <nav aria-label="PDF controls">
      <button disabled={page <= 1} aria-label="Previous page" onClick={() => setPage(page - 1)}><ChevronLeft/></button>
      <span aria-live="polite">{page} / {pages}</span>
      <button disabled={page >= pages} aria-label="Next page" onClick={() => setPage(page + 1)}><ChevronRight/></button>
      <button disabled={zoom <= 1} aria-label="Zoom out" onClick={() => setZoom(zoom - .5)}><Minus/></button>
      <button disabled={zoom >= 3} aria-label="Zoom in" onClick={() => setZoom(zoom + .5)}><Plus/></button>
    </nav>
  </div>;
}
