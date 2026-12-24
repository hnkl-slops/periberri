import { describe, expect, it } from 'vitest';
import { parseSync } from 'vite';
// @ts-expect-error The script has no types.
import { renameFetchImports } from '../scripts/renameFetchImports.mjs';

const rename = (source: string): string => renameFetchImports(source, 'game.ts', parseSync) as string;

describe('renameFetchImports', () => {
  it('renames types and values, but no text and no property', () => {
    const source = `import { Headers, type Response, File as Upload } from '@periberri/fetch';
// Headers あ
const read = (headers: Headers, { Response = 1, a }: X): Promise<Response[]> => log('Headers 😀', headers.Headers, { Headers, Response: a });
class Game { Headers = new Headers(); readonly last?: Upload; }
export { Headers, Headers as Other };
`;
    expect(rename(source)).toBe(`import { Headers as FetchHeaders, type Response as FetchResponse, File as Upload } from '@periberri/fetch';
// Headers あ
const read = (headers: FetchHeaders, { Response: FetchResponse = 1, a }: X): Promise<FetchResponse[]> => log('Headers 😀', headers.Headers, { Headers: FetchHeaders, Response: a });
class Game { Headers = new FetchHeaders(); readonly last?: Upload; }
export { FetchHeaders as Headers, FetchHeaders as Other };
`);
  });

  it('leaves files alone that use the classes of the platform or of another package', () => {
    const other = "import { Headers } from 'other';\nconst headers: Headers = new Headers();\n";
    expect(rename(other)).toBe(other);
    const passedOn = "export { Headers } from '@periberri/fetch';\nconst headers = new Headers();\n";
    expect(rename(passedOn)).toBe(passedOn);
  });
});
