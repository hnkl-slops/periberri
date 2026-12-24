import { Menu, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  DOC_CHAPTERS,
  extractChapterHeadings,
  getDocChapter,
} from '../data/docsContent.ts';
import type { RouteState } from '../lib/router.ts';
import { DocsArticle } from './DocsArticle.tsx';
import { DocsSidebar } from './DocsSidebar.tsx';
import { DocsToC } from './DocsToC.tsx';

interface DocsShellProps {
  readonly slug: string;
  readonly heading?: string;
  readonly onNavigate: (route: RouteState) => void;
}

export function DocsShell({ slug, heading, onNavigate }: DocsShellProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const chapter = getDocChapter(slug) ?? DOC_CHAPTERS[0]!;
  const chapterIndex = DOC_CHAPTERS.findIndex((c) => c.slug === chapter.slug);
  const prevChapter = chapterIndex > 0 ? DOC_CHAPTERS[chapterIndex - 1] : undefined;
  const nextChapter =
    chapterIndex >= 0 && chapterIndex < DOC_CHAPTERS.length - 1
      ? DOC_CHAPTERS[chapterIndex + 1]
      : undefined;

  const headings = extractChapterHeadings(chapter);
  const [activeHeadingId, setActiveHeadingId] = useState<string | undefined>(
    heading ?? headings[0]?.id,
  );

  useEffect(() => {
    if (heading) {
      setActiveHeadingId(heading);
      const target = document.getElementById(heading);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } else {
      setActiveHeadingId(headings[0]?.id);
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [chapter.slug, heading]);

  const handleSelectChapter = (nextSlug: string) => {
    setMobileNavOpen(false);
    onNavigate({ view: 'docs', slug: nextSlug });
  };

  const handleSelectHeading = (id: string) => {
    setActiveHeadingId(id);
    onNavigate({ view: 'docs', slug: chapter.slug, heading: id });
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-6">
      {/* Mobile sidebar toggle bar */}
      <div className="flex items-center justify-between border-b border-[#eaeaea] py-3 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileNavOpen((prev) => !prev)}
          className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-[#111111]"
        >
          {mobileNavOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          <span>{mobileNavOpen ? 'Close menu' : 'Documentation menu'}</span>
        </button>
        <span className="text-xs text-[#888888]">{chapter.shortTitle}</span>
      </div>

      {mobileNavOpen && (
        <div className="border-b border-[#eaeaea] pb-4 lg:hidden">
          <DocsSidebar activeSlug={chapter.slug} onSelectChapter={handleSelectChapter} />
        </div>
      )}

      {/* Desktop 3-column [240px_1fr_200px] grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] xl:grid-cols-[240px_1fr_200px]">
        <div className="hidden lg:block">
          <DocsSidebar activeSlug={chapter.slug} onSelectChapter={handleSelectChapter} />
        </div>

        <DocsArticle
          chapter={chapter}
          prevChapter={prevChapter}
          nextChapter={nextChapter}
          onSelectChapter={handleSelectChapter}
        />

        <DocsToC
          headings={headings}
          activeHeadingId={activeHeadingId}
          onSelectHeading={handleSelectHeading}
        />
      </div>
    </div>
  );
}
