import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Blob, Request, Response } from '@periberri/fetch';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchWithPlatform } from './native/platformFetch.ts';

describe('fetchWithPlatform', () => {
  const server = createServer(async (request, response) => {
    if (request.url === '/wait') return;
    const chunks: Uint8Array[] = [];
    for await (const chunk of request) chunks.push(chunk as Uint8Array);
    response.writeHead(203, 'Copied', { 'Set-Cookie': ['a=1', 'b=2'], 'X-Method': request.method! });
    response.end(Buffer.concat(chunks));
  });
  let url = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('sends what a Request holds and returns a Response', async () => {
    const response = await fetchWithPlatform(new Request(`${url}/`, { method: 'PATCH', body: 'hello' }));
    expect(response).toBeInstanceOf(Response);
    expect([response.status, response.statusText, response.url]).toEqual([203, 'Copied', `${url}/`]);
    expect([response.headers.get('x-method'), response.headers.getSetCookie()]).toEqual(['PATCH', ['a=1', 'b=2']]);
    expect(await response.text()).toBe('hello');
    const streamed = await fetchWithPlatform(url, { method: 'POST', body: new Blob(['ab']).stream(), duplex: 'half' });
    expect(await streamed.text()).toBe('ab');
  });

  it('rejects as the standard says', async () => {
    await expect(fetchWithPlatform(`${url}/wait`, { signal: AbortSignal.timeout(20) })).rejects.toMatchObject({ name: 'TimeoutError' });
    await expect(fetchWithPlatform('http://127.0.0.1:1/')).rejects.toBeInstanceOf(TypeError);
  });
});
