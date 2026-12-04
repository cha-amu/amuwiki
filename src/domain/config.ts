import {
  DEFAULT_BLOG_URL,
  KNOWN_PUBLICATION_URLS,
  isBlogOrigin,
} from './navigation';
import { safeUrl } from './wiki';

type Environment = {
  BASE_URL?: string;
  VITE_BLOG_URL?: string;
  VITE_WIKI_URL?: string;
  VITE_WIKI_BASE_URL?: string;
  VITE_WIKI_INDEX_URL?: string;
  VITE_PUBLIC_INDEX_URL?: string;
};

export function resolveConfig(env: Environment, currentUrl: string) {
  const publicationUrl = new URL(env.BASE_URL || '/amuwiki/', currentUrl)
    .href;
  // In production the blog is the host serving this publication, whichever of its
  // addresses that is; elsewhere (local QA) it is the configured or default blog.
  const current = new URL(currentUrl);
  const servingBlog = isBlogOrigin(current.origin)
    ? new URL('/', current).href
    : undefined;
  const blogUrl =
    safeUrl(env.VITE_BLOG_URL || '', currentUrl) ||
    servingBlog ||
    DEFAULT_BLOG_URL;
  const defaultWikiUrl = new URL('/wiki/', blogUrl).href;
  const wiki = new URL(
    safeUrl(env.VITE_WIKI_URL || env.VITE_WIKI_BASE_URL || '', blogUrl) ||
      defaultWikiUrl,
  );
  wiki.search = '';
  wiki.hash = '';
  // Old deployments may still configure the publication root as the wiki page.
  // Ignore that stale setting rather than sending visitors into a redirect loop.
  const isPublication = [publicationUrl, ...KNOWN_PUBLICATION_URLS].some(
    (base) => {
      const url = new URL(base);
      return (
        wiki.origin === url.origin &&
        wiki.pathname.replace(/\/+$/, '') ===
          url.pathname.replace(/\/+$/, '')
      );
    },
  );
  return {
    wikiUrl: isPublication ? defaultWikiUrl : wiki.href,
    indexUrl:
      safeUrl(
        env.VITE_WIKI_INDEX_URL || env.VITE_PUBLIC_INDEX_URL || '',
        currentUrl,
      ) || new URL('wiki-index.json', publicationUrl).href,
    blogUrl,
  };
}
