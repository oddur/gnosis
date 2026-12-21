// The user docs at /docs. One MDX file per page; `group` picks the sidebar group and `order` sorts pages inside it.
// A .mjs file, so the repository's root `tsc` (which includes every .ts file) does not try to resolve astro:content.
import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
import { DOCS_GROUPS } from './lib/docs-groups.mjs';

const docs = defineCollection({
  loader: glob({ pattern: '*.mdx', base: './src/content/docs' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    group: z.enum(DOCS_GROUPS),
    order: z.number().int().positive(),
    /** The whole page describes something only in a pre-release build. */
    prerelease: z.boolean().optional(),
  }),
});

export const collections = { docs };
