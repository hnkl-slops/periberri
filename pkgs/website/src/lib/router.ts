export type RouteState =
  | { readonly view: 'lp'; readonly section?: string }
  | { readonly view: 'docs'; readonly slug: string; readonly heading?: string };

export const DEFAULT_DOC_SLUG = 'getting-started';

/**
 * Parses a URL hash into a structured route state.
 * Supported forms:
 * - `` / `#` / `#/` -> Landing page top
 * - `#/features` / `#/studio` -> Landing page section
 * - `#/docs` -> Docs default chapter (`getting-started`)
 * - `#/docs/<slug>` -> Docs chapter
 * - `#/docs/<slug>#<heading>` -> Docs chapter + section anchor
 */
export function parseHashRoute(rawHash: string): RouteState {
  const cleaned = rawHash.replace(/^#/, '').trim();
  if (!cleaned || cleaned === '/') {
    return { view: 'lp' };
  }

  const normalized = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;

  if (normalized === '/docs' || normalized === '/docs/') {
    return { view: 'docs', slug: DEFAULT_DOC_SLUG };
  }

  if (normalized.startsWith('/docs/')) {
    const rest = normalized.slice('/docs/'.length);
    const hashIdx = rest.indexOf('#');
    if (hashIdx >= 0) {
      const slug = rest.slice(0, hashIdx).replace(/\/+$/, '') || DEFAULT_DOC_SLUG;
      const heading = decodeURIComponent(rest.slice(hashIdx + 1));
      return heading ? { view: 'docs', slug, heading } : { view: 'docs', slug };
    }
    const slug = rest.replace(/\/+$/, '') || DEFAULT_DOC_SLUG;
    return { view: 'docs', slug };
  }

  const section = normalized.replace(/^\/+/, '').replace(/\/+$/, '');
  return section ? { view: 'lp', section } : { view: 'lp' };
}

export function formatHashRoute(route: RouteState): string {
  if (route.view === 'lp') {
    return route.section ? `#/${route.section}` : '#/';
  }
  return route.heading
    ? `#/docs/${route.slug}#${encodeURIComponent(route.heading)}`
    : `#/docs/${route.slug}`;
}
