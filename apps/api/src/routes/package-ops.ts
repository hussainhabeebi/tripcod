// Package operations endpoints: documents, waitlist, privacy, Stripe,
// visa check, display currencies, events, promo codes, affiliates, settings.
//   /api/packages/ops/*        public (website; booking access token where needed)
//   /api/admin/package-ops/*   admin
//   /webhooks/stripe-packages  Stripe webhook

import { Hono } from "hono";
import type { Env, Variables } from "../types.js";

export const packageOpsPublicRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const packageOpsAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const stripePackagesWebhook = new Hono<{ Bindings: Env; Variables: Variables }>();
