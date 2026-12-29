import { z } from 'zod';
import { t, delayedProcedure } from '../trpc.js';
import { getSemanticNeighbours } from '../semantic-neighbours.js';
import { resolveSpaceAddress, spaceAddress } from '../spaces/address.js';
import { assertAllowed, viewerFor } from '../auth/access.js';
import { backfillEmbeddings } from '../embedding-backfill.js';
import { mergeIdeaSpace } from '../storage/merge-idea-space.js';
import { idsBeginningWith } from '../storage/id-prefixes.js';

export const spaceRouter = t.router({
  mergeIdeaSpace: delayedProcedure
    .input(z.object({
      space: spaceAddress,
      sourceSpace: z.string().trim().min(1),
      confirmationToken: z.string().min(1).optional()
    }))
    .mutation(async ({ ctx, input }) => {
      // Middleware checked write access to the destination. A token can have
      // different rights (or no rights at all) on the source.
      const source = resolveSpaceAddress(input.sourceSpace);
      const reader = viewerFor(ctx.session?.token, source.space, ctx.origin);
      assertAllowed('project.loadIdeas', 'query', reader, source.space);
      const result = await mergeIdeaSpace(input.space, source.path, input.confirmationToken);
      if (result.state === 'merged' && result.ideas > 0 && process.env.NODE_ENV !== 'test') {
        void backfillEmbeddings(input.space).catch(error => console.warn('Merged idea indexing failed:', error));
      }
      return result;
    }),

  getSemanticNeighbours: delayedProcedure
    .input(z.object({
      space: spaceAddress
    }))
    .query(async ({ input }) => {
      return await getSemanticNeighbours(input.space);
    }),

  // The full ids of ideas and phases from their beginnings: for each prefix,
  // every id that begins with it (none, one, or several to choose from).
  idsBeginningWith: delayedProcedure
    .input(z.object({
      space: spaceAddress,
      prefixes: z.array(z.string().regex(/^[0-9a-fA-F-]{4,36}$/)).max(100)
    }))
    .query(async ({ input }) => idsBeginningWith(input.space, input.prefixes))
});
