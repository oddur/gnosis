// Search over the docs (components/docs/DocsSearch.astro). Pagefind's index exists only on the built site.
// Each result links to the section with the most matches (Pagefind's sub-results), not to the top of the page.
// Keys: "/" moves to the search box. ArrowDown and ArrowUp move through the results. Escape clears the search and
// goes back to the box.
// Pagefind loads through window.loadPagefind, which the component defines in an inline script: an import() in this
// bundled module would get Vite's preload helper, and Astro inlines that helper with __VITE_PRELOAD__ unreplaced.
interface PagefindSubResult {
  url: string;
  title: string;
  excerpt: string;
  locations?: number[];
  weighted_locations?: unknown[];
}
/** The sub-result (page section) with the most matches. The first one wins a tie. */
function bestSection(sections: PagefindSubResult[] | undefined): PagefindSubResult | undefined {
  const count = (section: PagefindSubResult) => section.weighted_locations?.length ?? section.locations?.length ?? 0;
  if (!sections?.length) return undefined;
  return sections.reduce((best, section) => (count(section) > count(best) ? section : best));
}
interface PagefindResult {
  data: () => Promise<{
    url: string;
    excerpt: string;
    meta: { title?: string };
    sub_results?: PagefindSubResult[];
  }>;
}
interface Pagefind {
  options: (options: { excerptLength?: number }) => Promise<void>;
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
    )
      .then(async (loaded) => {
        // About 16 words: two or three lines in the sidebar.
        await loaded.options({ excerptLength: 16 });
        return loaded;
      })
      .catch(() => {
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
        // Pagefind lists the sub-results in page order. Open the section with the most matches; without sub-results,
        // the page.
        const hit = bestSection(page.sub_results) ?? page;
        const pageTitle = page.meta.title ?? page.url;
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = hit.url;
        const title = document.createElement('strong');
        title.textContent = pageTitle;
        if ('title' in hit && hit.title && hit.title !== pageTitle) {
          const section = document.createElement('span');
          section.className = 'docs-search-section';
          section.textContent = hit.title;
          title.append(' › ', section);
        }
        const excerpt = document.createElement('span');
        excerpt.className = 'docs-search-excerpt';
        // Pagefind's excerpt is text from these docs, escaped, with <mark> around the matches.
        excerpt.innerHTML = hit.excerpt;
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
  const links = () => [...list.querySelectorAll<HTMLAnchorElement>('a')];
  const clear = () => {
    input.value = '';
    input.dispatchEvent(new Event('input'));
    input.focus();
  };
  // Arrow keys move the focus: from the box into the results, between results, and from the first result back up.
  root.addEventListener('keydown', (event) => {
    // Keys that pick a character in an input method (Japanese, Chinese, Korean) belong to that input method.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const all = links();
    const at = all.indexOf(document.activeElement as HTMLAnchorElement);
    if (event.key === 'ArrowDown' && !list.hidden && all.length) {
      event.preventDefault();
      all[Math.min(at + 1, all.length - 1)].focus();
    } else if (event.key === 'ArrowUp' && at >= 0) {
      event.preventDefault();
      if (at === 0) input.focus();
      else all[at - 1].focus();
    } else if (event.key === 'Escape' && (input.value || at >= 0)) {
      event.preventDefault();
      clear();
    }
  });
  // "/" moves to the search box, unless the focus is in a field or the box is not on screen (the phone layout).
  document.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    if (!input.getClientRects().length) return;
    event.preventDefault();
    input.focus();
    input.select();
  });
}

export {}; // A module: its names stay out of the global scope.
