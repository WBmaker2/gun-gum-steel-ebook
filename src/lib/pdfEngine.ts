import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export type PdfDocument = pdfjsLib.PDFDocumentProxy;

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export async function loadPdf(buffer: ArrayBuffer): Promise<PdfDocument> {
  const loadingTask = pdfjsLib.getDocument({ data: buffer });
  return loadingTask.promise;
}

export function toFriendlyError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'PasswordException') return '암호가 걸린 PDF라 열 수 없어요.';
  if (name === 'InvalidPDFException') return '책 파일을 열 수 없어요. 잠시 후 다시 시도해 주세요.';
  if (name === 'AbortException') return '책을 여는 작업을 멈췄어요.';
  if (name === 'NetworkError' || name === 'TypeError') {
    return '책 파일을 불러오지 못했어요. 네트워크 연결을 확인해 주세요.';
  }
  return '책을 열지 못했어요. 잠시 후 다시 시도해 주세요.';
}

async function fetchPdfBuffer(
  url: string,
  onProgress?: (ratio: number | null) => void,
): Promise<ArrayBuffer> {
  const response = await fetch(url);
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || contentType.includes('text/html')) {
    const error = new Error(`PDF를 불러오지 못했어요 (HTTP ${response.status})`);
    error.name = 'NetworkError';
    throw error;
  }
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body || total === 0) {
    onProgress?.(null);
    return response.arrayBuffer();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      onProgress?.(Math.min(1, received / total));
    }
  }
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

export interface LoadedBook {
  doc: PdfDocument;
  pageCount: number;
  outline: OutlineItem[];
}

let bookPromise: Promise<LoadedBook> | null = null;
let lastProgress: number | null = null;
const progressListeners = new Set<(ratio: number | null) => void>();

function emitProgress(ratio: number | null) {
  lastProgress = ratio;
  for (const listener of progressListeners) listener(ratio);
}

export function loadBookFromUrl(
  url: string,
  onProgress?: (ratio: number | null) => void,
): Promise<LoadedBook> {
  if (onProgress) {
    progressListeners.add(onProgress);
    onProgress(lastProgress);
  }
  if (!bookPromise) {
    lastProgress = null;
    bookPromise = (async () => {
      const buffer = await fetchPdfBuffer(url, emitProgress);
      const doc = await loadPdf(buffer);
      let outline: OutlineItem[] = [];
      try {
        outline = await getOutline(doc);
      } catch {
        outline = [];
      }
      return { doc, pageCount: doc.numPages, outline };
    })();
    bookPromise = bookPromise.catch((err: unknown) => {
      bookPromise = null;
      lastProgress = null;
      throw err;
    });
  }
  const current = bookPromise;
  if (onProgress) {
    current
      .finally(() => progressListeners.delete(onProgress))
      .catch(() => undefined);
  }
  return current;
}

export interface PageSize {
  width: number;
  height: number;
}

export async function getPageSize(doc: PdfDocument, pageNumber: number): Promise<PageSize> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  page.cleanup();
  return { width: viewport.width, height: viewport.height };
}

export interface PageRenderTask {
  promise: Promise<string>;
  cancel: () => void;
}

/**
 * Render a page so its bitmap is about `targetPixelWidth` wide.
 * Pages in one PDF can differ in size (cover vs. content), so the scale is
 * computed from the page's own viewport instead of a shared zoom factor.
 * The caller can cancel a render that a newer page turn made pointless
 * (used while scrubbing the progress bar).
 */
export function renderPageAtWidthTask(
  doc: PdfDocument,
  pageNumber: number,
  targetPixelWidth: number,
): PageRenderTask {
  let renderTask: pdfjsLib.RenderTask | null = null;
  let cancelled = false;

  const promise = (async () => {
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(Math.max(targetPixelWidth / Math.max(1, base.width), 0.5), 4);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    renderTask = page.render({ canvas, viewport, background: '#ffffff' });
    await renderTask.promise;
    page.cleanup();
    if (cancelled) throw new Error('render-cancelled');
    return canvas.toDataURL('image/jpeg', 0.9);
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // already finished
      }
    },
  };
}

export interface OutlineItem {
  title: string;
  page: number | null;
  items: OutlineItem[];
}

interface RawOutlineItem {
  title?: string;
  dest?: unknown;
  items?: RawOutlineItem[];
}

export async function getOutline(doc: PdfDocument): Promise<OutlineItem[]> {
  const outline = (await doc.getOutline()) as RawOutlineItem[] | null;
  if (!outline || outline.length === 0) return [];
  const walk = async (items: RawOutlineItem[]): Promise<OutlineItem[]> => {
    const result: OutlineItem[] = [];
    for (const item of items) {
      let page: number | null = null;
      if (item.dest !== undefined && item.dest !== null) {
        try {
          const dest = (await doc.getDestination(String(item.dest))) ?? item.dest;
          if (Array.isArray(dest) && dest.length > 0) {
            const ref = dest[0];
            if (ref !== null && typeof ref === 'object' && 'num' in ref) {
              page = (await doc.getPageIndex(ref as { num: number; gen: number })) + 1;
            }
          }
        } catch {
          page = null;
        }
      }
      result.push({
        title: item.title ?? '',
        page,
        items: item.items ? await walk(item.items) : [],
      });
    }
    return result;
  };
  return walk(outline);
}

export class PageImageCache {
  private entries = new Map<number, string>();
  private capacity: number;

  constructor(capacity = 40) {
    this.capacity = capacity;
  }

  get(page: number): string | null {
    const url = this.entries.get(page);
    if (url !== undefined) {
      this.entries.delete(page);
      this.entries.set(page, url);
    }
    return url ?? null;
  }

  has(page: number): boolean {
    return this.entries.has(page);
  }

  set(page: number, url: string): void {
    if (this.entries.has(page)) this.entries.delete(page);
    this.entries.set(page, url);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
