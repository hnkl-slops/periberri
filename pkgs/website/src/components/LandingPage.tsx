import { PeriBerriStudioEmbed } from '@periberri/app';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { LANDING_CODE_TABS } from '../data/landingSamples.ts';
import type { RouteState } from '../lib/router.ts';
import { CodeBlock } from './CodeBlock.tsx';
import { EngineCanvasShowcase } from './EngineCanvasShowcase.tsx';
import {
  AudioIllustration,
  BuildsIllustration,
  DeclarativeUiIllustration,
  DialogueScriptIllustration,
  Graphics2D3DIllustration,
  LevelIllustration,
} from './FeatureGraphics.tsx';
import { PeriBerriMark } from './PeriBerriMark.tsx';

interface LandingPageProps {
  readonly onNavigate: (route: RouteState) => void;
}

const FEATURES = [
  {
    title: '3D Graphics',
    description:
      'Draw animated characters, glass, lights and fog with WebGPU.',
    docSlug: 'rendering',
    Graphic: Graphics2D3DIllustration,
  },
  {
    title: 'Dialogue Scripts',
    description:
      'Write branching conversations and stage directions in plain text. Export the lines to a spreadsheet for translation.',
    docSlug: 'dialogue',
    Graphic: DialogueScriptIllustration,
  },
  {
    title: 'Game UI',
    description:
      'Build HUDs and menus in TSX with hooks and Flexbox layout, drawn to a canvas.',
    docSlug: 'ui-and-skins',
    Graphic: DeclarativeUiIllustration,
  },
  {
    title: 'Levels',
    description:
      'Describe walls and terrain as data, then compute collisions and walkable paths from it.',
    docSlug: 'levels',
    Graphic: LevelIllustration,
  },
  {
    title: 'Audio',
    description:
      'Mix music, ambience, effects and voices. Synthesize sound effects, and move characters’ mouths with their voice.',
    docSlug: 'audio',
    Graphic: AudioIllustration,
  },
  {
    title: 'Builds',
    description:
      'Run games in the browser, or compile them ahead of time into a macOS, Windows, Linux or iOS app that draws with wgpu.',
    docSlug: 'exporting',
    Graphic: BuildsIllustration,
  },
] as const;

const STUDIO_COMMAND = 'pnpm studio:tauri';

export function LandingPage({ onNavigate }: LandingPageProps) {
  const [activeTab, setActiveTab] = useState(LANDING_CODE_TABS[0]!.id);
  const [cliCopied, setCliCopied] = useState(false);

  const currentTab =
    LANDING_CODE_TABS.find((tab) => tab.id === activeTab) ?? LANDING_CODE_TABS[0]!;

  const copyCli = () => {
    void navigator.clipboard?.writeText(STUDIO_COMMAND).then(() => {
      setCliCopied(true);
      window.setTimeout(() => setCliCopied(false), 1600);
    });
  };

  return (
    <main>
      {/* 1. Hero + interactive demos */}
      <section className="px-6 pb-20 pt-20 sm:pb-24 sm:pt-24">
        <div className="mx-auto max-w-4xl text-center">
          <h1 className="text-4xl font-semibold leading-[1.08] tracking-[-0.04em] text-[#111111] sm:text-6xl">
            A TypeScript Game Engine
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-[17px] leading-[1.65] text-[#666666] sm:text-[19px]">
            Build 3D, 2D and story-driven games in TypeScript, with an editor made for them. Run
            them in the browser or export a native app. PeriBerri is still in development.
          </p>

          <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate({ view: 'docs', slug: 'getting-started' })}
              className="cursor-pointer rounded-lg bg-[#111111] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#2a2a2a]"
            >
              Get Started
            </button>
            <a
              href="#/studio"
              onClick={(e) => {
                e.preventDefault();
                onNavigate({ view: 'lp', section: 'studio' });
              }}
              className="rounded-lg border border-[#eaeaea] bg-white px-5 py-2.5 text-sm font-medium text-[#111111] transition-colors hover:border-[#d4d4d8] hover:bg-[#fafafa]"
            >
              Explore Studio
            </a>
          </div>

          <div className="mt-5 flex justify-center">
            <button
              type="button"
              onClick={copyCli}
              className="inline-flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-1.5 font-mono text-[13px] text-[#666666] transition-colors hover:bg-[#fafafa] hover:text-[#111111]"
              aria-label="Copy PeriBerri Studio launch command"
            >
              <span className="select-none text-[#888888]">$</span>
              <span>{STUDIO_COMMAND}</span>
              {cliCopied ? (
                <Check className="size-3.5 text-[#0ea5e9]" />
              ) : (
                <Copy className="size-3.5 text-[#888888]" />
              )}
            </button>
          </div>
        </div>

        <EngineCanvasShowcase />
      </section>

      {/* 2. What's in PeriBerri? (3x2 Feature Grid) */}
      <section id="features" className="border-t border-[#eaeaea] px-6 py-20 sm:py-24">
        <div className="mx-auto max-w-6xl">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-[-0.03em] text-[#111111] sm:text-4xl">
              What&apos;s in PeriBerri?
            </h2>
            <p className="mt-3 text-[17px] leading-[1.6] text-[#666666]">
              The main parts, each with its own page in the docs.
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-[#eaeaea] bg-[#eaeaea] md:grid-cols-3">
            {FEATURES.map(({ title, description, docSlug, Graphic }) => (
              <button
                key={title}
                type="button"
                onClick={() => onNavigate({ view: 'docs', slug: docSlug })}
                className="group flex cursor-pointer flex-col bg-white p-7 text-left transition-colors hover:bg-[#fafafa]"
              >
                <div className="mb-5 h-32 w-full overflow-hidden rounded-lg border border-[#eaeaea] bg-[#fafafa] p-2">
                  <Graphic />
                </div>
                <h3 className="text-[17px] font-semibold tracking-[-0.02em] text-[#111111] transition-colors group-hover:text-[#0ea5e9]">
                  {title}
                </h3>
                <p className="mt-2 text-[15px] leading-[1.6] text-[#666666]">{description}</p>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 3. Familiar, readable code */}
      <section className="border-t border-[#eaeaea] px-6 py-20 sm:py-24">
        <div className="mx-auto max-w-4xl">
          <div className="text-center">
            <h2 className="text-2xl font-semibold tracking-[-0.03em] text-[#111111] sm:text-4xl">
              Familiar, readable code
            </h2>
            <p className="mt-3 text-[17px] leading-[1.6] text-[#666666]">
              Write gameplay in TypeScript, UI in TSX, and story scenes in <code>.pbtalk</code>.
            </p>
          </div>

          <div className="mt-10">
            <div className="mb-3 flex items-center justify-center gap-1">
              {LANDING_CODE_TABS.map((tab) => {
                const active = tab.id === currentTab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`cursor-pointer rounded-md px-3.5 py-1.5 font-mono text-[13px] transition-colors ${
                      active
                        ? 'bg-[#111111] text-white'
                        : 'text-[#666666] hover:bg-[#f4f4f5] hover:text-[#111111]'
                    }`}
                  >
                    {tab.filename}
                  </button>
                );
              })}
            </div>

            <CodeBlock
              code={currentTab.code}
              language={currentTab.language}
              filename={currentTab.filename}
              showLineNumbers
            />
          </div>
        </div>
      </section>

      {/* 4. Embedded PeriBerri Studio + closing CTA */}
      <section id="studio" className="border-t border-[#eaeaea] px-6 py-20 sm:py-24">
        <div className="mx-auto max-w-6xl">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-[-0.03em] text-[#111111] sm:text-4xl">
              PeriBerri Studio
            </h2>
            <p className="mt-3 text-[17px] leading-[1.65] text-[#666666]">
              Edit scripts, dialogue and translations next to a preview of your game. You can try it
              here with a sample project. Building a game needs the desktop app, which you start
              with <code>pnpm studio:tauri</code>.
            </p>
          </div>

          <div className="mt-10">
            <PeriBerriStudioEmbed heightClass="h-[640px]" />
          </div>

          {/* Closing CTA */}
          <div className="mt-20 border-t border-[#eaeaea] pt-16 text-center">
            <h2 className="text-2xl font-semibold tracking-[-0.03em] text-[#111111] sm:text-3xl">
              Start building with PeriBerri
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-[16px] text-[#666666]">
              The first page of the docs covers setup and the project folder.
            </p>
            <div className="mt-7">
              <button
                type="button"
                onClick={() => onNavigate({ view: 'docs', slug: 'getting-started' })}
                className="cursor-pointer rounded-lg bg-[#111111] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#2a2a2a]"
              >
                Read the Docs
              </button>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-[#eaeaea] px-6 py-8">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 text-sm text-[#666666] sm:flex-row">
          <div className="flex items-center gap-2 text-[#111111]">
            <PeriBerriMark className="size-5" />
            <span className="font-medium">PeriBerri</span>
          </div>
          <div className="flex items-center gap-6">
            <a
              href="#/docs/getting-started"
              onClick={(e) => {
                e.preventDefault();
                onNavigate({ view: 'docs', slug: 'getting-started' });
              }}
              className="transition-colors hover:text-[#111111]"
            >
              Docs
            </a>
            <a
              href="#/docs/internals-architecture"
              onClick={(e) => {
                e.preventDefault();
                onNavigate({ view: 'docs', slug: 'internals-architecture' });
              }}
              className="transition-colors hover:text-[#111111]"
            >
              Internals
            </a>
            <a
              href="#/features"
              onClick={(e) => {
                e.preventDefault();
                onNavigate({ view: 'lp', section: 'features' });
              }}
              className="transition-colors hover:text-[#111111]"
            >
              Features
            </a>
            <a
              href="#/studio"
              onClick={(e) => {
                e.preventDefault();
                onNavigate({ view: 'lp', section: 'studio' });
              }}
              className="transition-colors hover:text-[#111111]"
            >
              Studio
            </a>
          </div>
        </div>
      </footer>
    </main>
  );
}
