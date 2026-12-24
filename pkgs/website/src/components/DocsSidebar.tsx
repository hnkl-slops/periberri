import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DOC_GROUPS, searchDocs } from '../data/docsContent.ts';

interface DocsSidebarProps {
  readonly activeSlug: string;
  readonly onSelectChapter: (slug: string) => void;
}

export function DocsSidebar({ activeSlug, onSelectChapter }: DocsSidebarProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (e.key === 'Escape' && document.activeElement === inputRef.current) {
        setQuery('');
        inputRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const trimmed = query.trim();
  const searchResults = trimmed ? searchDocs(trimmed) : [];
  const guideGroups = DOC_GROUPS.filter((g) => g.part === 'guide');
  const internalsGroups = DOC_GROUPS.filter((g) => g.part === 'internals');

  return (
    <aside className="w-full shrink-0 lg:sticky lg:top-16 lg:h-[calc(100vh-4rem)] lg:w-[240px] lg:overflow-y-auto lg:border-r lg:border-[#eaeaea] lg:pr-4">
      <div className="py-6">
        {/* Search input with / shortcut */}
        <div className="relative mb-6">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#888888]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search docs…"
            className="w-full rounded-md border border-[#eaeaea] bg-[#fafafa] py-1.5 pl-8 pr-8 text-[13px] text-[#111111] placeholder:text-[#888888] focus:border-[#111111] focus:bg-white focus:outline-none"
            aria-label="Search documentation"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-[#888888] hover:text-[#111111]"
              aria-label="Clear search"
            >
              <X className="size-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-[#eaeaea] bg-white px-1.5 py-0.5 text-[11px] text-[#888888]">
              /
            </kbd>
          )}
        </div>

        {/* Search results mode */}
        {trimmed ? (
          <div>
            <div className="mb-2 text-xs font-medium text-[#888888]">
              {searchResults.length === 0
                ? 'No matching pages'
                : `${searchResults.length} result${searchResults.length === 1 ? '' : 's'}`}
            </div>
            <ul className="space-y-1">
              {searchResults.map((res) => (
                <li key={res.slug}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectChapter(res.slug);
                      setQuery('');
                    }}
                    className="w-full cursor-pointer rounded-md px-2.5 py-2 text-left transition-colors hover:bg-[#fafafa]"
                  >
                    <div className="text-[13px] font-medium text-[#111111]">{res.title}</div>
                    <div className="mt-0.5 line-clamp-2 text-xs text-[#666666]">
                      {res.matchedSnippet}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <nav aria-label="Documentation navigation">
            {/* Part 1: User Guide */}
            <div className="space-y-6">
              {guideGroups.map((bucket) => (
                <div key={bucket.group}>
                  <div className="mb-2 px-2 text-xs font-semibold text-[#111111]">
                    {bucket.group}
                  </div>
                  <ul className="space-y-0.5 border-l border-[#eaeaea]">
                    {bucket.chapters.map((chapter) => {
                      const active = chapter.slug === activeSlug;
                      return (
                        <li key={chapter.slug}>
                          <button
                            type="button"
                            onClick={() => onSelectChapter(chapter.slug)}
                            className={`-ml-px block w-full cursor-pointer border-l-2 py-1.5 pl-3 pr-2 text-left text-[13.5px] transition-colors ${
                              active
                                ? 'border-[#0ea5e9] font-medium text-[#111111]'
                                : 'border-transparent text-[#666666] hover:border-[#d4d4d8] hover:text-[#111111]'
                            }`}
                          >
                            {chapter.shortTitle}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>

            {/* Strict visual separator between User Guide and Engine Internals */}
            <div className="my-7 border-t border-[#eaeaea]" />

            {/* Part 2: Engine Internals */}
            <div className="space-y-4">
              {internalsGroups.map((bucket) => (
                <div key={bucket.group}>
                  <div className="mb-1 px-2 text-xs font-semibold text-[#111111]">
                    Engine Internals
                  </div>
                  <p className="mb-2.5 px-2 text-[12px] leading-snug text-[#888888]">
                    For contributors working on the runtime and formats.
                  </p>
                  <ul className="space-y-0.5 border-l border-[#eaeaea]">
                    {bucket.chapters.map((chapter) => {
                      const active = chapter.slug === activeSlug;
                      return (
                        <li key={chapter.slug}>
                          <button
                            type="button"
                            onClick={() => onSelectChapter(chapter.slug)}
                            className={`-ml-px block w-full cursor-pointer border-l-2 py-1.5 pl-3 pr-2 text-left text-[13.5px] transition-colors ${
                              active
                                ? 'border-[#0ea5e9] font-medium text-[#111111]'
                                : 'border-transparent text-[#666666] hover:border-[#d4d4d8] hover:text-[#111111]'
                            }`}
                          >
                            {chapter.shortTitle}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </nav>
        )}
      </div>
    </aside>
  );
}
