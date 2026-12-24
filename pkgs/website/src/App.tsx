import { useEffect, useState } from 'react';
import { DocsShell } from './components/DocsShell.tsx';
import { LandingPage } from './components/LandingPage.tsx';
import { PeriBerriMark } from './components/PeriBerriMark.tsx';
import {
  DEFAULT_DOC_SLUG,
  formatHashRoute,
  parseHashRoute,
  type RouteState,
} from './lib/router.ts';

export function App() {
  const [route, setRoute] = useState<RouteState>(() =>
    parseHashRoute(typeof window !== 'undefined' ? window.location.hash : ''),
  );

  useEffect(() => {
    const onHashChange = () => {
      setRoute(parseHashRoute(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (route.view === 'lp') {
      if (route.section) {
        const target = document.getElementById(route.section);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [route]);

  const navigate = (next: RouteState) => {
    const nextHash = formatHashRoute(next);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    } else if (next.view === 'lp' && next.section) {
      document.getElementById(next.section)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (next.view === 'lp') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setRoute(next);
  };

  return (
    <div className="min-h-screen bg-white text-[#111111]">
      <header className="sticky top-0 z-30 h-16 border-b border-[#eaeaea] bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between px-6">
          <div className="flex items-center gap-8">
            <a
              href="#/"
              onClick={(e) => {
                e.preventDefault();
                navigate({ view: 'lp' });
              }}
              className="inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.02em] text-[#111111]"
            >
              <PeriBerriMark className="size-6" />
              <span>PeriBerri</span>
            </a>

            <nav aria-label="Primary" className="hidden items-center gap-6 text-sm sm:flex">
              <a
                href={`#/docs/${DEFAULT_DOC_SLUG}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate({ view: 'docs', slug: DEFAULT_DOC_SLUG });
                }}
                className={`transition-colors ${
                  route.view === 'docs'
                    ? 'font-medium text-[#111111]'
                    : 'text-[#666666] hover:text-[#111111]'
                }`}
              >
                Docs
              </a>
              <a
                href="#/features"
                onClick={(e) => {
                  e.preventDefault();
                  navigate({ view: 'lp', section: 'features' });
                }}
                className="text-[#666666] transition-colors hover:text-[#111111]"
              >
                Features
              </a>
              <a
                href="#/studio"
                onClick={(e) => {
                  e.preventDefault();
                  navigate({ view: 'lp', section: 'studio' });
                }}
                className="text-[#666666] transition-colors hover:text-[#111111]"
              >
                Studio
              </a>
            </nav>
          </div>

          <button
            type="button"
            onClick={() => navigate({ view: 'docs', slug: DEFAULT_DOC_SLUG })}
            className="cursor-pointer rounded-lg bg-[#111111] px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#2a2a2a]"
          >
            Get Started
          </button>
        </div>
      </header>

      {route.view === 'lp' ? (
        <LandingPage onNavigate={navigate} />
      ) : (
        <DocsShell slug={route.slug} heading={route.heading} onNavigate={navigate} />
      )}
    </div>
  );
}
