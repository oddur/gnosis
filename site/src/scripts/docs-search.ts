// Search over the docs (components/docs/DocsSearch.astro). Pagefind's index exists only on the built site.
// Pagefind loads through window.loadPagefind, which the component defines in an inline script: an import() in this
// bundled module would get Vite's preload helper, and Astro inlines that helper with __VITE_PRELOAD__ unreplaced.
interface PagefindResult {
  data: () => Promise<{ url: string; excerpt: string; meta: { title?: string } }>;
}
interface Pagefind {
  search: (query: string) => Promise<{ results: PagefindResult[] } | null>;
  debouncedSearch: (query: string, options?: object, ms?: number) => Promise<{ results: PagefindResult[] } | null>;
}
const root = document.querySelector<HTMLElement>('[data-docs-search]');
const input = root?.querySelector<HTMLInputElement>('input');
const list = root?.querySelector<HTMLOListElement>('ol');
const status = root?.querySelector<HTMLElement>('[role="status"]');
if (root && input && list && status) {
  root.hidden = false;
  let pagefind: Promise<Pagefind | undefined> | undefined;
  // A failed load is not kept, so the next query tries again.
  const load = () =>
    (pagefind ??= (
      (window as { loadPagefind?: () => Promise<Pagefind> }).loadPagefind?.() ?? Promise.reject(new Error('No loader'))
    ).catch(() => {
      pagefind = undefined;
      return undefined;
    }));
  input.addEventListener('focus', () => void load(), { once: true });
  let latest = 0;
  input.addEventListener('input', async () => {
    const query = input.value.trim();
    const run = ++latest;
    if (!query) {
      list.hidden = true;
      list.replaceChildren();
      status.textContent = '';
      return;
    }
    const search = await load();
    if (!search) {
      if (run !== latest) return;
      // `astro dev` has no index. On the built site, a failed load is a network error.
      status.textContent = import.meta.env.DEV
        ? 'Search works on the built site (npm run build, then npm run preview).'
        : 'Search couldn’t load. Try again.';
      return;
    }
    const found = await search.debouncedSearch(query, {}, 150);
    if (found === null || run !== latest) return; // A newer query replaced this one.
    const pages = await Promise.all(found.results.slice(0, 8).map((result) => result.data()));
    if (run !== latest) return;
    list.replaceChildren(
      ...pages.map((page) => {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = page.url;
        const title = document.createElement('strong');
        title.textContent = page.meta.title ?? page.url;
        const excerpt = document.createElement('span');
        // Pagefind's excerpt is text from these docs, escaped, with <mark> around the matches.
        excerpt.innerHTML = page.excerpt;
        link.append(title, excerpt);
        item.append(link);
        return item;
      })
    );
    list.hidden = pages.length === 0;
    status.textContent = pages.length
      ? `${found.results.length} ${found.results.length === 1 ? 'page' : 'pages'} found`
      : 'No pages found';
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value) {
      input.value = '';
      input.dispatchEvent(new Event('input'));
    }
  });
}

export {}; // A module: its names stay out of the global scope.
