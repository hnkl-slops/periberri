import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path, { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, normalizePath, type EnvironmentModuleNode, type Plugin } from 'vite';
import { listProjectFiles } from '../builder/src/projectScenes.ts';
import { listProjectAssets, resolveProjectAsset } from './scripts/projectAssets.ts';
import { readProjectDisk, watchProjectDisk } from './scripts/projectDisk.ts';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const pkgsDir = resolve(appDir, '..');
const examplesDir = `${normalizePath(resolve(pkgsDir, '..', 'examples'))}/`;

/** The folder of the project that `url` asks for, when it is an example. A browser can open no other folder. */
function findExampleDir(url: string): string | null {
  const dir = new URLSearchParams(url.slice(url.indexOf('?'))).get('projectDir') ?? '';
  if (!/^examples\/[^/\\]+\/?$/.test(dir) || dir.includes('..')) return null;
  const projectDir = path.resolve(pkgsDir, '..', dir);
  return fs.existsSync(projectDir) ? projectDir : null;
}

/**
 * Generic dev-server middleware allowing PeriBerri Studio's runtime preview pane
 * to compile and serve ANY opened PeriBerri project (`entryScript` + in-memory editor overlays)
 * on the same secure `http://localhost` origin (enabling WebGPU, Pointer Lock, and Web Audio).
 */
function periberriProjectPreviewPlugin(): Plugin {
  const compiledFrames = new Map<string, { html: string; projectDir: string }>();
  /** The projects whose assets were listed, by the id in the address their assets are served under. */
  const listedProjects = new Map<string, string>();
  /** The icons last listed for each of those projects. Unlike other assets, they can be anywhere in the project. */
  const listedIcons = new Map<string, ReadonlySet<string>>();
  let seq = 1;

  return {
    name: 'periberri-project-preview-server',
    hotUpdate: {
      order: 'post',
      // Studio watches the open project itself. A hot update would give the views loaded after it a second, empty store.
      handler({ file, modules, timestamp }) {
        if (!file.startsWith(examplesDir)) return;
        const seen = new Set<EnvironmentModuleNode>();
        for (const module of modules) this.environment.moduleGraph.invalidateModule(module, seen, timestamp);
        return [];
      },
    },
    configureServer(server) {
      server.middlewares.use('/__periberri_preview', (req, res, next) => {
        const url = req.url ?? '';
        if (req.method === 'POST' && url.startsWith('/ui-layers')) {
          void (async () => {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            const { bundleUiLayers } = (await import(new URL('./scripts/bundleUiLayers.mjs', import.meta.url).href)) as {
              bundleUiLayers: (input: unknown) => Promise<unknown>;
            };
            const answer = await bundleUiLayers(JSON.parse(Buffer.concat(chunks).toString())).then(
              (layers) => ({ layers }),
              (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
            );
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(answer));
          })().catch(next);
          return;
        }

        if (req.method === 'POST' && url.startsWith('/compile')) {
          let body = '';
          req.setEncoding('utf8');
          req.on('data', (chunk: string) => {
            body += chunk;
          });
          req.on('end', () => {
            void (async () => {
              try {
                const payload = body.trim() ? JSON.parse(body) : {};
                const bundlerUrl = new URL(
                  './scripts/bundleProjectPreview.mjs',
                  import.meta.url,
                ).href;
                const { bundleProjectPreview } = (await import(bundlerUrl)) as {
                  bundleProjectPreview: (input: unknown) => Promise<{
                    html: string;
                    entryScript: string;
                    resolvedProjectDir: string;
                  }>;
                };
                const built = await bundleProjectPreview(payload);
                const id = `frame_${seq++}_${Date.now().toString(36)}`;
                const assetBaseScript = `<script>window.__PERIBERRI_ASSET_BASE__ = "/__periberri_preview/assets/${id}/";</script>`;
                const htmlWithAssets = built.html.replace('<head>', `<head>${assetBaseScript}`);
                compiledFrames.set(id, { html: htmlWithAssets, projectDir: built.resolvedProjectDir });
                // Keep bounded cache of recent frames
                if (compiledFrames.size > 16) {
                  const oldest = compiledFrames.keys().next().value;
                  if (oldest) compiledFrames.delete(oldest);
                }
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(
                  JSON.stringify({
                    ok: true,
                    frameUrl: `/__periberri_preview/frame/${id}.html`,
                    entryScript: built.entryScript,
                    resolvedProjectDir: built.resolvedProjectDir,
                  }),
                );
              } catch (err) {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(
                  JSON.stringify({
                    ok: false,
                    error:
                      err instanceof Error
                        ? err.stack || err.message
                        : String(err),
                  }),
                );
              }
            })();
          });
          return;
        }

        if (req.method === 'GET' && /^\/(?:disk|changes)\?/.test(url)) {
          const projectDir = findExampleDir(url);
          if (!projectDir) {
            res.statusCode = 404;
            res.end('No such example');
            return;
          }
          if (url.startsWith('/disk?')) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify(readProjectDisk(projectDir)));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
          res.flushHeaders();
          const stop = watchProjectDisk(projectDir, () => res.write('data: changed\n\n'));
          res.on('close', stop);
          return;
        }

        if (req.method === 'GET' && url.startsWith('/asset-list?')) {
          const dir = new URLSearchParams(url.slice(url.indexOf('?'))).get('projectDir') ?? '';
          const projectDir = path.resolve(pkgsDir, '..', dir);
          const id = `project_${Buffer.from(projectDir).toString('hex')}`;
          listedProjects.set(id, projectDir);
          const files = listProjectAssets(projectDir);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ base_url: `/__periberri_preview/assets/${id}/`, files }));
          return;
        }

        if (req.method === 'GET' && url.startsWith('/file-list?')) {
          const dir = new URLSearchParams(url.slice(url.indexOf('?'))).get('projectDir') ?? '';
          const files = listProjectFiles(path.resolve(pkgsDir, '..', dir));
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify(files.filter((file) => !path.basename(file).startsWith('.'))));
          return;
        }

        if (req.method === 'GET' && url.startsWith('/icon-list?')) {
          const query = new URLSearchParams(url.slice(url.indexOf('?')));
          const projectDir = path.resolve(pkgsDir, '..', query.get('projectDir') ?? '');
          const id = `project_${Buffer.from(projectDir).toString('hex')}`;
          listedProjects.set(id, projectDir);
          void (async () => {
            const iconsUrl = new URL('./scripts/projectIcons.mjs', import.meta.url).href;
            const { listProjectIcons } = (await import(iconsUrl)) as {
              listProjectIcons: (projectDir: string, current: string) => { files: string[]; current_exists: boolean } | null;
            };
            const icons = listProjectIcons(projectDir, query.get('current') ?? '');
            listedIcons.set(id, new Set(icons?.files));
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(icons && { base_url: `/__periberri_preview/assets/${id}/`, ...icons }));
          })().catch(next);
          return;
        }

        if (req.method === 'GET' && url.startsWith('/frame/')) {
          const match = /^\/frame\/([a-zA-Z0-9_]+)\.html/.exec(url);
          const entry = match?.[1] ? compiledFrames.get(match[1]) : undefined;
          if (!entry) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end('Preview frame expired; trigger a preview reload.');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(entry.html);
          return;
        }

        if (req.method === 'GET' && url.startsWith('/assets/')) {
          const cleanUrl = url.split('?')[0] ?? '';
          const match = /^\/assets\/([a-zA-Z0-9_]+)\/(.+)$/.exec(cleanUrl);
          const projectDir = match?.[1] && (compiledFrames.get(match[1])?.projectDir ?? listedProjects.get(match[1]));
          if (projectDir && match?.[2]) {
            const name = decodeURIComponent(match[2]);
            const isIcon = url.endsWith('?icon') && listedIcons.get(match[1]!)?.has(name);
            const target = isIcon ? path.join(projectDir, name) : resolveProjectAsset(projectDir, name);
            if (target) {
              const ext = path.extname(target).toLowerCase();
              const mime =
                ext === '.wav' ? 'audio/wav' :
                ext === '.m4a' || ext === '.mp4' ? 'audio/mp4' :
                ext === '.ogg' ? 'audio/ogg' :
                ext === '.mp3' ? 'audio/mpeg' :
                ext === '.png' ? 'image/png' :
                ext === '.json' ? 'application/json; charset=utf-8' :
                'application/octet-stream';
              res.statusCode = 200;
              res.setHeader('Content-Type', mime);
              // The address of a file stays the same when another program changes it.
              res.setHeader('Cache-Control', 'no-store');
              // Without it, an audio player cannot tell how long the sound is.
              res.setHeader('Content-Length', fs.statSync(target).size);
              fs.createReadStream(target).pipe(res);
              return;
            }
          }
          res.statusCode = 404;
          res.end('Asset not found');
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), periberriProjectPreviewPlugin()],
  resolve: {
    alias: [
      {
        find: '@periberri/gui/jsx-runtime',
        replacement: resolve(pkgsDir, 'gui/src/jsx-runtime.ts'),
      },
      {
        find: '@periberri/gui/jsx-dev-runtime',
        replacement: resolve(pkgsDir, 'gui/src/jsx-runtime.ts'),
      },
      {
        find: '@periberri/dialogue/lsp',
        replacement: resolve(pkgsDir, 'dialogue/src/lsp/index.ts'),
      },
      {
        find: '@periberri/hal/web',
        replacement: resolve(pkgsDir, 'hal/src/web/index.ts'),
      },
      {
        find: '@periberri/hal/native',
        replacement: resolve(pkgsDir, 'hal/src/native/index.ts'),
      },
      {
        find: /^@periberri\/core\/([a-z0-9-]+)$/,
        replacement: resolve(pkgsDir, 'core/src/$1.ts'),
      },
      {
        find: /^@periberri\/([a-z0-9-]+)$/,
        replacement: resolve(pkgsDir, '$1/src/index.ts'),
      },
    ],
  },
  optimizeDeps: {
    // Pre-bundling copies loro-crdt's wasm-bindgen glue, while the `.wasm` it imports still links
    // to the original glue, so the wasm instance is never handed to the copy that LoroDoc calls.
    exclude: ['loro-crdt'],
    // Found only once the first editor opens, which would reload the page in the middle of work.
    include: ['monaco-yaml', 'monaco-yaml/yaml.worker.js'],
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
