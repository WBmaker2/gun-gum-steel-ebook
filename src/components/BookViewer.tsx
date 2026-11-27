import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { PageFlip } from 'page-flip';
import { BOOK } from '../lib/bookInfo';
import {
  PageImageCache,
  getPageSize,
  renderPageAtWidthTask,
  type OutlineItem,
  type PageRenderTask,
  type PdfDocument,
} from '../lib/pdfEngine';
import UpdateLogModal from './UpdateLogModal';

interface BookViewerProps {
  doc: PdfDocument;
  pageCount: number;
  outline: OutlineItem[];
}

interface BookDims {
  w: number;
  h: number;
  pageW: number;
  pageH: number;
  portrait: boolean;
}

type Orientation = 'portrait' | 'landscape';

const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3];

function clampPage(n: number, total: number): number {
  return Math.min(Math.max(1, Math.round(n)), total);
}

/**
 * The PDF's first page is the book cover, so flip page 0 is PDF page 1.
 * After the cover, spreads run (2,3), (4,5) … like a real book.
 * The final element is a custom back cover.
 */
function buildPageElements(pageCount: number): {
  els: HTMLElement[];
  imgs: (HTMLImageElement | null)[];
} {
  const els: HTMLElement[] = [];
  const imgs: (HTMLImageElement | null)[] = [];

  for (let i = 0; i <= pageCount; i += 1) {
    const el = document.createElement('div');
    if (i === pageCount) {
      el.className = 'book-page book-page-back';
      const inner = document.createElement('div');
      inner.className = 'cover-inner cover-inner-back';
      const kicker = document.createElement('p');
      kicker.className = 'cover-kicker';
      kicker.textContent = BOOK.school;
      const title = document.createElement('p');
      title.className = 'cover-title cover-title-small';
      title.textContent = BOOK.title;
      const rule = document.createElement('span');
      rule.className = 'cover-rule';
      const meta = document.createElement('p');
      meta.className = 'cover-meta';
      meta.textContent = `전체 ${pageCount}쪽 · ${BOOK.program}`;
      inner.append(kicker, title, rule, meta);
      el.appendChild(inner);
      imgs.push(null);
    } else {
      el.className = 'book-page book-page-content';
      const frame = document.createElement('div');
      frame.className = 'page-frame';
      const img = document.createElement('img');
      img.className = 'page-img';
      img.alt = `${i + 1}쪽`;
      img.draggable = false;
      const loader = document.createElement('div');
      loader.className = 'page-loader';
      const num = document.createElement('span');
      num.className = 'page-num';
      num.textContent = String(i + 1);
      loader.appendChild(num);
      frame.append(img, loader);
      el.appendChild(frame);
      imgs.push(img);
    }
    els.push(el);
  }

  return { els, imgs };
}

export default function BookViewer({ doc, pageCount, outline }: BookViewerProps) {
  const viewerRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const hostWrapRef = useRef<HTMLDivElement | null>(null);
  const bookScaleRef = useRef<HTMLDivElement | null>(null);

  const flipRef = useRef<PageFlip | null>(null);
  const imgsRef = useRef<(HTMLImageElement | null)[]>([]);
  const cacheRef = useRef(new PageImageCache(40));
  const queueRef = useRef<number[]>([]);
  const processingRef = useRef(false);
  const cancelledRef = useRef(false);
  const currentIndexRef = useRef(0);
  const zoomRef = useRef(1);
  const pageCountRef = useRef(pageCount);
  useEffect(() => {
    pageCountRef.current = pageCount;
  });
  const aspectRef = useRef({ width: 595, height: 842 });
  const dimsRef = useRef<BookDims | null>(null);
  const skipZoomEffectRef = useRef(true);
  const startPdfRef = useRef(0);

  const [bookDims, setBookDims] = useState<BookDims | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [orientation, setOrientation] = useState<Orientation>('landscape');
  const [zoom, setZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pageInput, setPageInput] = useState('');
  const [logOpen, setLogOpen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);

  const progressRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const scrubFrameRef = useRef<number | null>(null);
  const scrubPageRef = useRef<number | null>(null);
  const activeRenderRef = useRef<PageRenderTask | null>(null);

  const applyRendered = useCallback((flipIndex: number, url: string) => {
    const img = imgsRef.current[flipIndex];
    if (!img) return;
    const preload = new Image();
    preload.onload = () => {
      if (cancelledRef.current) return;
      img.src = url;
      img.classList.add('page-img-loaded');
      img.closest('.page-frame')?.classList.add('page-loaded');
    };
    preload.src = url;
  }, []);

  const pdfAtFlip = (flipIndex: number): number | null => {
    if (flipIndex < 0 || flipIndex >= pageCountRef.current) return null;
    return flipIndex + 1;
  };

  const flipOfPdf = (pdfPage: number): number => pdfPage - 1;

  const processQueue = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    try {
      while (!cancelledRef.current && queueRef.current.length > 0) {
        const pdfPage = queueRef.current.shift();
        if (pdfPage === undefined) break;
        if (pdfPage < 1 || pdfPage > pageCountRef.current) continue;
        let url = cacheRef.current.get(pdfPage);
        if (!url) {
          try {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const targetWidth =
              (dimsRef.current?.pageW ?? 420) * zoomRef.current * dpr * 1.15;
            const task = renderPageAtWidthTask(doc, pdfPage, targetWidth);
            activeRenderRef.current = task;
            url = await task.promise;
            activeRenderRef.current = null;
          } catch {
            activeRenderRef.current = null;
            continue;
          }
          if (cancelledRef.current) return;
          cacheRef.current.set(pdfPage, url);
        }
        applyRendered(flipOfPdf(pdfPage), url);
      }
    } finally {
      processingRef.current = false;
    }
  }, [applyRendered, doc]);

  const enqueueAround = useCallback(
    (center: number) => {
      const total = pageCountRef.current;
      const centerPdf = pdfAtFlip(center) ?? pdfAtFlip(center - 1) ?? pdfAtFlip(center + 1) ?? 1;
      const candidates: number[] = [];
      for (let i = center - 4; i <= center + 4; i += 1) {
        const pdf = pdfAtFlip(i);
        if (pdf !== null && pdf >= 1 && pdf <= total) candidates.push(pdf);
      }
      candidates.sort((a, b) => Math.abs(a - centerPdf) - Math.abs(b - centerPdf));
      for (const c of candidates) {
        if (!cacheRef.current.has(c) && !queueRef.current.includes(c)) {
          queueRef.current.push(c);
        }
      }
      void processQueue();
    },
    // pdfAtFlip is a pure helper over pageCountRef
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [processQueue],
  );

  const jumpToPage = useCallback(
    (page: number) => {
      const flip = flipRef.current;
      if (!flip) return;
      const total = pageCountRef.current;
      const target = clampPage(page, total);
      if (currentIndexRef.current === target - 1) return;
      // A render for the previous scrub position is now wasted work.
      activeRenderRef.current?.cancel();
      activeRenderRef.current = null;
      flip.turnToPage(target - 1);
      // Render the spread we just landed on before the surrounding pages.
      const spread =
        flip.getOrientation() === 'landscape' ? [target, target + 1] : [target];
      const visible = spread.filter(
        (p) => p >= 1 && p <= total && !cacheRef.current.has(p),
      );
      const keep = queueRef.current.filter(
        (p) => !visible.includes(p) && Math.abs(p - target) <= 8,
      );
      const queue = queueRef.current;
      if (visible.length > 0 || keep.length !== queue.length) {
        queue.splice(0, queue.length, ...visible, ...keep);
        if (visible.length > 0) void processQueue();
      }
    },
    [processQueue],
  );

  const pageFromClientX = useCallback((clientX: number): number => {
    const el = progressRef.current;
    const total = pageCountRef.current;
    if (!el || total <= 1) return 1;
    const rail = el.querySelector<HTMLElement>('.progress-rail') ?? el;
    const rect = rail.getBoundingClientRect();
    const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
    return clampPage(1 + Math.min(1, Math.max(0, ratio)) * (total - 1), total);
  }, []);

  const scrubTo = useCallback(
    (clientX: number) => {
      scrubPageRef.current = pageFromClientX(clientX);
      if (scrubFrameRef.current !== null) return;
      scrubFrameRef.current = window.requestAnimationFrame(() => {
        scrubFrameRef.current = null;
        if (scrubPageRef.current !== null) jumpToPage(scrubPageRef.current);
      });
    },
    [jumpToPage, pageFromClientX],
  );

  const endScrub = useCallback(
    (clientX?: number) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      setScrubbing(false);
      if (scrubFrameRef.current !== null) {
        window.cancelAnimationFrame(scrubFrameRef.current);
        scrubFrameRef.current = null;
      }
      if (clientX !== undefined) jumpToPage(pageFromClientX(clientX));
      scrubPageRef.current = null;
    },
    [jumpToPage, pageFromClientX],
  );

  const startScrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    setScrubbing(true);
    jumpToPage(pageFromClientX(e.clientX));
  };

  const moveScrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    scrubTo(e.clientX);
  };

  const stopScrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    endScrub(e.clientX);
  };

  const cancelScrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    endScrub();
  };

  const computeDims = useCallback((): BookDims => {
    const stage = stageRef.current;
    const stageW = stage?.clientWidth ?? 800;
    const stageH = stage?.clientHeight ?? 600;
    const ratio = aspectRef.current.height / Math.max(1, aspectRef.current.width);
    const pad = 64;
    const availW = Math.max(120, stageW - pad);
    const availH = Math.max(120, stageH - pad);
    const byHeight = availH / ratio;
    let pageW: number;
    let portrait: boolean;
    if (availW < 2 * byHeight) {
      portrait = true;
      pageW = Math.min(availW, byHeight);
    } else {
      portrait = false;
      pageW = Math.min(availW / 2, byHeight);
    }
    const safePageW = Math.max(40, Math.round(pageW));
    const safePageH = Math.max(40, Math.round(safePageW * ratio));
    return {
      w: portrait ? safePageW : safePageW * 2,
      h: safePageH,
      pageW: safePageW,
      pageH: safePageH,
      portrait,
    };
  }, []);

  useEffect(() => {
    cancelledRef.current = false;
    const host = hostWrapRef.current;
    const cache = cacheRef.current;
    const queue = queueRef.current;
    if (!host) return;
    let flip: PageFlip | null = null;
    let cancelledLocal = false;
    let resizeTimer: number | null = null;

    const start = () => {
      const totalFlip = pageCountRef.current + 1;
      const preserve = startPdfRef.current;
      const startFlipIndex =
        preserve === 0 ? 0 : preserve === -1 ? totalFlip - 1 : preserve - 1;
      if (flip) {
        try {
          flip.destroy();
        } catch {
          flip = null;
        }
        flip = null;
      }
      host.innerHTML = '';
      cache.clear();
      queue.length = 0;
      const dims = computeDims();
      dimsRef.current = dims;
      setBookDims(dims);
      setOrientation(dims.portrait ? 'portrait' : 'landscape');
      const { els, imgs } = buildPageElements(pageCountRef.current);
      imgsRef.current = imgs;
      const el = document.createElement('div');
      host.appendChild(el);
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      flip = new PageFlip(el, {
        startPage: startFlipIndex,
        size: 'fixed',
        width: dims.pageW,
        height: dims.pageH,
        usePortrait: true,
        showCover: true,
        drawShadow: true,
        flippingTime: reduced ? 1 : 800,
        maxShadowOpacity: 0.5,
        mobileScrollSupport: false,
      });
      flipRef.current = flip;
      flip.on('flip', (e) => {
        const idx = typeof e.data === 'number' ? e.data : startFlipIndex;
        currentIndexRef.current = idx;
        setCurrentIndex(idx);
        if (idx === 0) {
          startPdfRef.current = 0;
        } else if (idx >= totalFlip - 1) {
          startPdfRef.current = -1;
        } else {
          const pdf = pdfAtFlip(idx);
          if (pdf !== null) startPdfRef.current = pdf;
        }
        enqueueAround(idx);
      });
      flip.on('changeOrientation', (e) => {
        if (e.data === 'portrait' || e.data === 'landscape') {
          setOrientation(e.data);
        }
      });
      flip.loadFromHTML(els);
      const resolvedIndex = flip.getCurrentPageIndex();
      currentIndexRef.current = resolvedIndex;
      setCurrentIndex(resolvedIndex);
      enqueueAround(resolvedIndex);
    };

    const run = async () => {
      try {
        aspectRef.current = await getPageSize(doc, 1);
      } catch {
        aspectRef.current = { width: 595, height: 842 };
      }
      if (cancelledLocal) return;
      start();
    };
    void run();

    const onResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (cancelledLocal) return;
        const next = computeDims();
        const prev = dimsRef.current;
        if (!prev || next.w !== prev.w || next.h !== prev.h) {
          start();
        }
      }, 200);
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelledLocal = true;
      cancelledRef.current = true;
      activeRenderRef.current?.cancel();
      activeRenderRef.current = null;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      if (flip) {
        try {
          flip.destroy();
        } catch {
          flip = null;
        }
        flip = null;
      }
      flipRef.current = null;
      cache.clear();
      queue.length = 0;
      host.innerHTML = '';
    };
  }, [computeDims, doc, enqueueAround]);

  useEffect(() => {
    zoomRef.current = zoom;
    if (skipZoomEffectRef.current) {
      skipZoomEffectRef.current = false;
      return;
    }
    cacheRef.current.clear();
    activeRenderRef.current?.cancel();
    activeRenderRef.current = null;
    enqueueAround(currentIndexRef.current);
    const frame = window.requestAnimationFrame(() => {
      const stage = stageRef.current;
      const book = bookScaleRef.current;
      if (!stage || !book) return;
      const stageRect = stage.getBoundingClientRect();
      const bookRect = book.getBoundingClientRect();
      const focusX = currentIndexRef.current === 0 ? 0.75 : 0.5;
      const centerX = bookRect.left - stageRect.left + stage.scrollLeft + bookRect.width * focusX;
      const centerY = bookRect.top - stageRect.top + stage.scrollTop + bookRect.height * 0.5;
      stage.scrollLeft = centerX - stage.clientWidth / 2;
      stage.scrollTop = centerY - stage.clientHeight / 2;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [zoom, enqueueAround]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const goNext = useCallback(() => {
    const flip = flipRef.current;
    if (!flip) return;
    const last = flip.getOrientation() === 'portrait' ? pageCountRef.current : pageCountRef.current - 1;
    if (currentIndexRef.current >= last) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) flip.turnToNextPage();
    else flip.flipNext('top');
  }, []);

  const goPrev = useCallback(() => {
    const flip = flipRef.current;
    if (!flip) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) flip.turnToPrevPage();
    else flip.flipPrev('top');
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNext, goPrev]);

  const zoomIn = useCallback(() => {
    setZoom((z) => ZOOM_STEPS.find((s) => s > z + 0.001) ?? z);
  }, []);

  const zoomOut = useCallback(() => {
    setZoom((z) => [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? z);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const root = viewerRef.current;
    if (!root) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch {
      return;
    }
  }, []);

  const submitJump = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(pageInput);
    const flip = flipRef.current;
    if (!flip || !Number.isFinite(n)) return;
    flip.turnToPage(flipOfPdf(clampPage(n, pageCount)));
    setPageInput('');
  };

  const flatOutline = useMemo(() => {
    const flat: { title: string; page: number | null; depth: number }[] = [];
    const walk = (items: OutlineItem[], depth: number) => {
      for (const item of items) {
        flat.push({ title: item.title, page: item.page, depth });
        walk(item.items, depth + 1);
      }
    };
    walk(outline, 0);
    return flat.slice(0, 100);
  }, [outline]);

  const totalFlipPages = pageCount + 1;
  const lastReachableIndex = orientation === 'portrait' ? pageCount : pageCount - 1;
  const visiblePdfs: number[] = [];
  if (currentIndex === 0) {
    visiblePdfs.push(1);
  } else if (currentIndex < totalFlipPages - 1) {
    const leftPdf = currentIndex + 1;
    if (leftPdf <= pageCount) visiblePdfs.push(leftPdf);
    if (orientation === 'landscape') {
      const rightPdf = currentIndex + 2;
      if (rightPdf <= pageCount) visiblePdfs.push(rightPdf);
    }
  }
  let indicator: string;
  if (currentIndex <= 0) {
    indicator = `표지 · 1/${pageCount}쪽`;
  } else if (currentIndex >= totalFlipPages - 1) {
    indicator = `뒷표지 · ${pageCount}/${pageCount}쪽`;
  } else if (visiblePdfs.length === 0) {
    indicator = `뒷표지 · ${pageCount}/${pageCount}쪽`;
  } else if (visiblePdfs.length === 1) {
    indicator = `${visiblePdfs[0]}쪽 / ${pageCount}쪽`;
  } else {
    indicator = `${visiblePdfs[0]}–${visiblePdfs[1]}쪽 / ${pageCount}쪽`;
  }
  const progress = visiblePdfs.length > 0 ? Math.max(...visiblePdfs) / pageCount : 1;

  return (
    <section className="viewer" ref={viewerRef} aria-label="전자책 보기">
      <header className="viewer-topbar">
        <div className="viewer-title">
          <span className="viewer-bookmark" aria-hidden="true" />
          <span className="viewer-filename">{BOOK.title}</span>
          <span className="viewer-indicator">{indicator}</span>
        </div>
        <div className="viewer-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="이전 페이지"
            title="이전 페이지 (←)"
            onClick={goPrev}
            disabled={currentIndex <= 0}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="다음 페이지"
            title="다음 페이지 (→)"
            onClick={goNext}
            disabled={currentIndex >= lastReachableIndex}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <span className="viewer-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn"
            aria-label="축소"
            title="축소"
            onClick={zoomOut}
            disabled={zoom <= 1}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8h10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            className="zoom-label"
            aria-label="확대율 초기화"
            title="확대율 초기화"
            onClick={() => setZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="확대"
            title="확대"
            onClick={zoomIn}
            disabled={zoom >= 3}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8h10M8 3v10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
          <span className="viewer-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn"
            aria-label={isFullscreen ? '전체화면 종료' : '전체화면'}
            title={isFullscreen ? '전체화면 종료' : '전체화면'}
            onClick={() => void toggleFullscreen()}
          >
            {isFullscreen ? (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5.5 2H2v3.5M10.5 2H14v3.5M5.5 14H2V10.5M10.5 14H14V10.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M9 2h5v5M14 2 9.5 6.5M7 14H2V9M2 14l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
          <span className="viewer-divider" aria-hidden="true" />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => flipRef.current?.turnToPage(0)}
            disabled={currentIndex <= 0}
          >
            표지로
          </button>
        </div>
      </header>

      <div className="stage" ref={stageRef}>
        {bookDims === null && <p className="stage-loading">책을 펼치는 중…</p>}
        <div
          className="scale-space"
          style={{ width: (bookDims?.w ?? 100) * zoom, height: (bookDims?.h ?? 100) * zoom }}
        >
          <div
            className="book-scale"
            ref={bookScaleRef}
            style={{ width: bookDims?.w ?? 100, height: bookDims?.h ?? 100, transform: `scale(${zoom})` }}
          >
            <div className="book-host" ref={hostWrapRef} />
          </div>
        </div>
      </div>

      <footer className="viewer-bottom">
        <div
          className={`progress-track${scrubbing ? ' progress-track-active' : ''}`}
          ref={progressRef}
          role="slider"
          tabIndex={0}
          aria-label="페이지 이동"
          aria-valuemin={1}
          aria-valuemax={pageCount}
          aria-valuenow={visiblePdfs.length > 0 ? Math.max(...visiblePdfs) : pageCount}
          aria-valuetext={indicator}
          title="끌어서 페이지를 넘기세요"
          onPointerDown={startScrub}
          onPointerMove={moveScrub}
          onPointerUp={stopScrub}
          onPointerCancel={cancelScrub}
          onKeyDown={(e) => {
            if (e.key === 'Home') {
              e.preventDefault();
              jumpToPage(1);
            } else if (e.key === 'End') {
              e.preventDefault();
              jumpToPage(pageCount);
            }
          }}
        >
          <div className="progress-rail">
            <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
          </div>
          <span
            className="progress-thumb"
            aria-hidden="true"
            style={{ left: `${progress * 100}%` }}
          />
        </div>
        <div className="viewer-bottom-row">
          {flatOutline.length > 0 && (
            <details className="toc">
              <summary className="toc-summary">목차 {flatOutline.length}개</summary>
              <div className="toc-panel" role="list">
                {flatOutline.map((item, i) => (
                  <button
                    key={`${item.title}-${i}`}
                    type="button"
                    className="toc-item"
                    style={{ paddingLeft: `${12 + item.depth * 16}px` }}
                    disabled={item.page === null}
                    onClick={() => {
                      if (item.page) flipRef.current?.turnToPage(flipOfPdf(item.page));
                    }}
                  >
                    {item.title || `제목 없음`}{item.page ? ` · ${item.page}쪽` : ''}
                  </button>
                ))}
              </div>
            </details>
          )}
          <form className="page-jump" onSubmit={submitJump}>
            <label htmlFor="page-jump-input">페이지</label>
            <input
              id="page-jump-input"
              type="number"
              min={1}
              max={pageCount}
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              inputMode="numeric"
            />
            <span>/ {pageCount}쪽</span>
            <button type="submit" className="btn btn-secondary btn-sm">
              이동
            </button>
          </form>
          <div className="viewer-bottom-end">
            <p className="viewer-hint">화살표 키 · 책이나 아래 막대를 끌어서 넘겨요</p>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setLogOpen(true)}
            >
              업데이트 내역
            </button>
          </div>
        </div>
      </footer>

      <UpdateLogModal open={logOpen} onClose={() => setLogOpen(false)} />
    </section>
  );
}
