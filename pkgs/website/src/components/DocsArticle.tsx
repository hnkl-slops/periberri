import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { DocBlock, DocChapter } from '../data/docsContent.ts';
import { CodeBlock } from './CodeBlock.tsx';

interface DocsArticleProps {
  readonly chapter: DocChapter;
  readonly prevChapter?: DocChapter;
  readonly nextChapter?: DocChapter;
  readonly onSelectChapter: (slug: string) => void;
}

function renderBlock(block: DocBlock, index: number) {
  switch (block.type) {
    case 'heading':
      if (block.level === 2) {
        return (
          <h2
            key={index}
            id={block.id}
            className="mt-12 scroll-mt-24 border-t border-[#eaeaea] pt-8 text-2xl font-semibold tracking-[-0.03em] text-[#111111] first:mt-8 first:border-t-0 first:pt-0"
          >
            {block.text}
          </h2>
        );
      }
      return (
        <h3
          key={index}
          id={block.id}
          className="mt-8 scroll-mt-24 text-lg font-semibold tracking-[-0.02em] text-[#111111]"
        >
          {block.text}
        </h3>
      );

    case 'paragraph':
      return (
        <p key={index} className="mt-4 text-[16px] leading-[1.75] text-[#444444]">
          {block.text}
        </p>
      );

    case 'code':
      return (
        <CodeBlock
          key={index}
          code={block.code}
          language={block.language}
          filename={block.filename}
        />
      );

    case 'table':
      return (
        <div
          key={index}
          className="my-6 overflow-x-auto rounded-lg border border-[#eaeaea] bg-white"
        >
          <table className="w-full border-collapse text-left text-[14px]">
            <thead>
              <tr className="border-b border-[#eaeaea] bg-[#fafafa]">
                {block.headers.map((header) => (
                  <th key={header} className="px-4 py-2.5 font-semibold text-[#111111]">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eaeaea]">
              {block.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className={`px-4 py-3 align-top leading-relaxed ${
                        cIdx === 0 ? 'font-medium text-[#111111]' : 'text-[#555555]'
                      }`}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case 'callout': {
      const borderAccent =
        block.tone === 'caution'
          ? 'border-l-[#f97316]'
          : block.tone === 'tip'
            ? 'border-l-[#0ea5e9]'
            : 'border-l-[#111111]';
      return (
        <div
          key={index}
          className={`my-6 rounded-r-lg border border-[#eaeaea] border-l-2 ${borderAccent} bg-[#fafafa] px-5 py-4`}
        >
          <div className="text-[14px] font-semibold text-[#111111]">{block.title}</div>
          <p className="mt-1.5 text-[14.5px] leading-[1.65] text-[#555555]">{block.text}</p>
        </div>
      );
    }

    case 'list':
      return (
        <ul key={index} className="my-4 space-y-2.5 pl-5 text-[15.5px] leading-[1.7] text-[#444444] list-disc">
          {block.items.map((item, idx) => (
            <li key={idx}>
              {item.lead && <strong className="font-semibold text-[#111111]">{item.lead}: </strong>}
              <span>{item.text}</span>
            </li>
          ))}
        </ul>
      );
  }
}

export function DocsArticle({
  chapter,
  prevChapter,
  nextChapter,
  onSelectChapter,
}: DocsArticleProps) {
  return (
    <article className="min-w-0 flex-1 py-8 lg:px-10">
      <header className="pb-6">
        <div className="mb-2 text-sm text-[#666666]">
          {chapter.part === 'internals' ? 'Engine Internals' : chapter.group}
        </div>
        <h1 className="text-3xl font-semibold tracking-[-0.03em] text-[#111111] sm:text-4xl">
          {chapter.title}
        </h1>
        <p className="mt-3 text-[17px] leading-[1.65] text-[#666666]">{chapter.summary}</p>
      </header>

      <div>{chapter.blocks.map((block, index) => renderBlock(block, index))}</div>

      {/* Previous / Next chapter navigation */}
      <nav
        aria-label="Chapter pagination"
        className="mt-16 grid grid-cols-1 gap-4 border-t border-[#eaeaea] pt-8 sm:grid-cols-2"
      >
        {prevChapter ? (
          <button
            type="button"
            onClick={() => onSelectChapter(prevChapter.slug)}
            className="flex cursor-pointer flex-col items-start rounded-lg border border-[#eaeaea] bg-white p-4 text-left transition-colors hover:border-[#d4d4d8] hover:bg-[#fafafa]"
          >
            <span className="inline-flex items-center gap-1.5 text-xs text-[#888888]">
              <ArrowLeft className="size-3.5" />
              Previous
            </span>
            <span className="mt-1 text-sm font-medium text-[#111111]">{prevChapter.shortTitle}</span>
          </button>
        ) : (
          <div />
        )}

        {nextChapter ? (
          <button
            type="button"
            onClick={() => onSelectChapter(nextChapter.slug)}
            className="flex cursor-pointer flex-col items-end rounded-lg border border-[#eaeaea] bg-white p-4 text-right transition-colors hover:border-[#d4d4d8] hover:bg-[#fafafa]"
          >
            <span className="inline-flex items-center gap-1.5 text-xs text-[#888888]">
              Next
              <ArrowRight className="size-3.5" />
            </span>
            <span className="mt-1 text-sm font-medium text-[#111111]">{nextChapter.shortTitle}</span>
          </button>
        ) : (
          <div />
        )}
      </nav>
    </article>
  );
}
