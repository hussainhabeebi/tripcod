// Cloudflare AI reactions to package events. Called (never awaited on the
// customer's critical path) from lib/packages.ts and the package routes.
// Every function must swallow its own errors.

import type { Db } from "@tripcod/db";
import type { Env } from "../types.js";

export const aiHooks = {
  // Package created / edited / published: refresh its search embedding.
  async onPackageSaved(_env: Env, _db: Db, _packageId: string): Promise<void> {},
  // New review: sentiment, flag negatives, refresh the package's review summary.
  async onReviewCreated(_env: Env, _db: Db, _reviewId: string): Promise<void> {},
  // New enquiry: lead score, budget band, summary and a drafted reply.
  async onEnquiryCreated(_env: Env, _db: Db, _enquiryId: string): Promise<void> {},
  // Cron: backfill missing embeddings / summaries in small batches.
  async sweep(_env: Env, _db: Db): Promise<unknown> { return null; },
};
