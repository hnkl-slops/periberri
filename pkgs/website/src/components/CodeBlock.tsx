import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { type CodeLanguage, tokenizeCode } from '../lib/tokenizer.ts';

interface CodeBlockProps {
  readonly code: string;
  readonly language: CodeLanguage;
  readonly filename?: string;
  readonly showLineNumbers?: boolean;
}

export function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers = false,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const lines = tokenizeCode(code, language);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="my-5 overflow-hidden rounded-lg border border-[#eaeaea] bg-[#fafafa]">
      {filename && (
        <div className="flex items-center justify-between border-b border-[#eaeaea] bg-white px-4 py-2 text-xs text-[#666666]">
          <span className="font-mono text-[12px] text-[#555555]">{filename}</span>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-xs text-[#666666] transition-colors hover:bg-[#f4f4f5] hover:text-[#111111]"
            aria-label="Copy code"
          >
            {copied ? (
              <>
                <Check className="size-3.5 text-[#0ea5e9]" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="size-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      )}
      <div className="relative overflow-x-auto">
        {!filename && (
          <button
            type="button"
            onClick={handleCopy}
            className="absolute top-2.5 right-2.5 inline-flex cursor-pointer items-center gap-1 rounded border border-[#eaeaea] bg-white px-2 py-1 text-xs text-[#666666] transition-colors hover:bg-[#f4f4f5] hover:text-[#111111]"
            aria-label="Copy code"
          >
            {copied ? <Check className="size-3.5 text-[#0ea5e9]" /> : <Copy className="size-3.5" />}
          </button>
        )}
        <pre className="m-0 p-4 text-[13px] leading-[1.65]">
          <code>
            {lines.map((tokens, idx) => (
              <div key={idx} className="min-h-[1.65em]">
                {showLineNumbers && (
                  <span className="mr-4 inline-block w-6 select-none text-right text-[#a1a1aa]">
                    {idx + 1}
                  </span>
                )}
                {tokens.length === 0
                  ? '\u00A0'
                  : tokens.map((tok, tIdx) => (
                      <span key={tIdx} className={`tok-${tok.kind}`}>
                        {tok.text}
                      </span>
                    ))}
              </div>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}
