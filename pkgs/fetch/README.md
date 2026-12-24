# `@periberri/fetch`

The classes of the [Fetch Standard](https://fetch.spec.whatwg.org/): `Request`, `Response`, `Headers`, `FormData`, `Blob`, `File` and `ReadableStream`. `hal.net.fetch` takes and returns them, in browsers and in native games.

## Usage

```ts
import { FormData, type Response } from '@periberri/fetch';

const form = new FormData();
form.append('score', '1200');
const response: Response = await hal.net.fetch('https://game.example/scores', { method: 'POST', body: form });
if (!response.ok) throw new Error(response.headers.get('x-reason') ?? response.statusText);
```

This package sends nothing itself. The README of [`native/periberri-fetch`](../../native/periberri-fetch) lists what is supported, and where native games differ from the standard.

## Import the classes in every file that names them

- The global classes of browsers are not the same. `hal.net.fetch` does not accept a global `FormData`, for example.
- Import them from `@periberri/fetch` itself, not through another file of the game, and not as `import * as`.

The second rule is for native builds. Perry 0.5.1665 goes by the name of a type. For a parameter of the type `Headers`, `Request` or `Response` it calls its own class, although the file imports this one, and gives `null` or throws. The Studio therefore renames what a file imports from here, in the copy that it hands to Perry. `pkgs/app/scripts/renameFetchImports.mjs` does that. Inside this package the names begin with `Fetch` already.

To see whether a later Perry still needs this, compile and run a program with a class `Headers` of its own in another file:

```ts
import { Headers } from './headers.ts';

const read = (headers: Headers): string | null => headers.get('a');
console.log(read(new Headers([['a', 'b']])));
```

It prints `null` instead of `b` while the problem exists.
