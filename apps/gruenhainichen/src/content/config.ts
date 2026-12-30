import { defineCollection, z } from 'astro:content';

const ortsteilEnum = z.enum(['borstendorf', 'gruenhainichen', 'waldkirchen']);

const ortsteile = defineCollection({
  type: 'content',
  schema: z.object({
    name: z.string(),
    key: ortsteilEnum,
    tagline: z.string(),
    description: z.string(),
    image: z.string().optional(),
    order: z.number().default(0),
  }),
});

export const collections = { ortsteile };
