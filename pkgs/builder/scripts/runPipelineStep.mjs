/** Runs one step of a project's pipeline in a process of its own. `src/pipeline.ts` starts it. */

import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

// A project outside the repository has no `node_modules/` with the engine. Each package finds itself by its own name.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const name = /^@periberri\/([^/]+)/.exec(specifier)?.[1];
    if (name === undefined) return nextResolve(specifier, context);
    return nextResolve(specifier, { ...context, parentURL: new URL(`../../${name}/package.json`, import.meta.url).href });
  },
});

const [module, context] = process.argv.slice(2);
const { default: run } = await import(pathToFileURL(module).href);
if (typeof run !== 'function') throw new Error(`${module} has no function as its default export`);
await run(JSON.parse(context));
