import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

const { checkGameGlobals } = (await import(new URL('../scripts/checkGameGlobals.mjs', import.meta.url).href)) as {
  checkGameGlobals(
    entry: string,
    projectDir: string,
    parse: typeof parseSync,
    readFile: (file: string) => string | undefined,
  ): void;
};

const check = (files: Record<string, string>): void =>
  checkGameGlobals('/game/main.ts', '/game', parseSync, (file) => files[file.replaceAll('\\', '/').replace(/^.*\/game\//, '')]);

describe('checkGameGlobals', () => {
  it.each([
    ['localStorage.setItem("a", "b");', 'localStorage. Use app.hal.storage'],
    ['if (typeof document !== "undefined") {}', 'document'],
    ['const ctx = new (globalThis as any).AudioContext();', 'AudioContext'],
    ['const { navigator } = globalThis;', 'navigator'],
    ['console.log(process.env);', 'process'],
    ['function f(location: string) { return location; }\nexport const a = location;', 'main.ts:2 uses location'],
    ['postMessage("a");', 'postMessage'],
  ])('refuses %s', (source, message) => {
    expect(() => check({ 'main.ts': source })).toThrow(message);
  });

  it('lets a game use the language, what every platform shares, and its own names', () => {
    const source = `
      import { document } from './names.ts';
      type Page = Window;
      interface Bag { window: HTMLElement }
      const { window, a: { history } = { history: 1 } } = app.hal;
      class Image { name = document; static fetch() { return new Image(); } }
      for (const location of [1]) console.log(location, performance.now(), new Map(), window.width, history);
      try { setTimeout(() => {}, 1); } catch (alert) { throw alert; }
      export const app = { hal: { window: { width: 1 }, a: { history: 2 } }, navigator: Image.fetch, status() {} };
      export default ({ top }: { top: number }) => top;
    `;
    expect(() => check({ 'main.ts': source, 'names.ts': 'export const document = 1;' })).not.toThrow();
  });

  it('follows imports, also into workers, and leaves other files alone', () => {
    const files = {
      'main.ts': "import W from './sum.worker.ts?worker&inline';\nimport './part';\nnew W();",
      'part.ts': 'export {};',
      'sum.worker.ts': 'onmessage = ({ data }) => postMessage(data);',
      'part.test.ts': 'document.title;',
    };
    expect(() => check(files)).not.toThrow();
    expect(() => check({ ...files, 'part.ts': '\nlocalStorage.clear();' })).toThrow('part.ts:2 uses localStorage');
    expect(() => check({ ...files, 'sum.worker.ts': 'postMessage(self.name);' })).toThrow('sum.worker.ts:1 uses self');
  });
});
