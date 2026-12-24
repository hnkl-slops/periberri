interface HeadingItem {
  readonly id: string;
  readonly text: string;
  readonly level: 2 | 3;
}

interface DocsToCProps {
  readonly headings: readonly HeadingItem[];
  readonly activeHeadingId?: string;
  readonly onSelectHeading: (id: string) => void;
}

export function DocsToC({ headings, activeHeadingId, onSelectHeading }: DocsToCProps) {
  if (headings.length === 0) return null;

  return (
    <aside className="hidden xl:block xl:w-[200px] xl:shrink-0">
      <div className="sticky top-16 py-8">
        <div className="mb-3 text-xs font-semibold text-[#111111]">On this page</div>
        <ul className="space-y-2 border-l border-[#eaeaea]">
          {headings.map((h) => {
            const active = activeHeadingId === h.id;
            return (
              <li key={h.id}>
                <button
                  type="button"
                  onClick={() => onSelectHeading(h.id)}
                  className={`-ml-px block w-full cursor-pointer border-l-2 text-left text-[13px] leading-snug transition-colors ${
                    h.level === 3 ? 'pl-5' : 'pl-3'
                  } ${
                    active
                      ? 'border-[#0ea5e9] font-medium text-[#111111]'
                      : 'border-transparent text-[#666666] hover:text-[#111111]'
                  }`}
                >
                  {h.text}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
