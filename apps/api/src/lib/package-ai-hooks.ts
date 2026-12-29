// Cloudflare AI reactions to package events. Called (never awaited on the
// customer's critical path) from lib/packages.ts and the package routes.
// Every function swallows its own errors.

import type { Db } from "@tripcod/db";
import type { Env } from "../types.js";
import { aiAvailable } from "./cf-ai.js";
import { aiSweep, classifyReview, reembedPackage, triageEnquiry } from "./package-ai.js";

const quiet = (label: string) => (err: unknown) => console.error(`[package-ai] ${label}:`, err instanceof Error ? err.message : err);

export const aiHooks = {
  // Package created / edited / published: refresh its search embedding.
  async onPackageSaved(env: Env, db: Db, packageId: string): Promise<void> {
    if (!aiAvailable(env)) return;
    await reembedPackage(env, db, packageId).catch(quiet("embed"));
  },
  // New review: sentiment, flag negatives, refresh the package's review summary (approved reviews only).
  async onReviewCreated(env: Env, db: Db, reviewId: string): Promise<void> {
    if (!aiAvailable(env)) return;
    await classifyReview(env, db, reviewId).catch(quiet("review"));
  },
  // New enquiry: lead score, budget band, summary, tags and a drafted reply.
  async onEnquiryCreated(env: Env, db: Db, enquiryId: string): Promise<void> {
    if (!aiAvailable(env)) return;
    await triageEnquiry(env, db, enquiryId).catch(quiet("triage"));
  },
  // Cron: backfill embeddings, review summaries, triage and review sentiment in small batches.
  async sweep(env: Env, db: Db): Promise<unknown> {
    return aiSweep(env, db).catch((err) => { quiet("sweep")(err); return null; });
  },
};
