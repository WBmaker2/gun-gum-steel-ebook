import { useCallback, useEffect, useState } from 'react';
import BookViewer from './components/BookViewer';
import { BOOK } from './lib/bookInfo';
import { loadBookFromUrl, toFriendlyError, type LoadedBook } from './lib/pdfEngine';

const BOOK_URL = `${import.meta.env.BASE_URL}${BOOK.url}`;

type Phase = 'loading' | 'viewer' | 'error';

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [book, setBook] = useState<LoadedBook | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;

    loadBookFromUrl(BOOK_URL, (ratio) => {
      if (active) setProgress(ratio);
    })
      .then((loaded) => {
        if (!active) return;
        setBook(loaded);
        setPhase('viewer');
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(toFriendlyError(err));
        setPhase('error');
      });

    return () => {
      active = false;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setPhase('loading');
    setError(null);
    setProgress(null);
    setAttempt((n) => n + 1);
  }, []);

  if (phase === 'viewer' && book) {
    return <BookViewer doc={book.doc} pageCount={book.pageCount} outline={book.outline} />;
  }

  if (phase === 'error') {
    return (
      <main className="loader-screen">
        <section className="loader-card" role="alert">
          <p className="loader-kicker">{BOOK.program}</p>
          <h1 className="loader-title">{BOOK.title}</h1>
          <p className="loader-message">{error ?? '책을 열지 못했어요.'}</p>
          <button type="button" className="btn btn-primary btn-pulse btn-lg" onClick={retry}>
            다시 열기
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="loader-screen">
      <section className="loader-card" aria-live="polite" aria-busy="true">
        <p className="loader-kicker">{BOOK.program}</p>
        <h1 className="loader-title">{BOOK.title}</h1>
        <p className="loader-author">{BOOK.author}</p>
        <div
          className="loader-track"
          role="progressbar"
          aria-label="책 불러오는 중"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}
        >
          <div
            className={`loader-fill${progress === null ? ' loader-fill-waiting' : ''}`}
            style={progress === null ? undefined : { width: `${Math.round(progress * 100)}%` }}
          />
        </div>
        <p className="loader-status">
          {progress === null ? '책을 펼치는 중…' : `책을 펼치는 중… ${Math.round(progress * 100)}%`}
        </p>
        <p className="loader-meta">{BOOK.period}</p>
      </section>
    </main>
  );
}
