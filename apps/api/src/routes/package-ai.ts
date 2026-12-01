// Cloudflare AI endpoints for tour packages.
//   /api/packages/ai/*            public (website)
//   /api/admin/package-ai/*       admin tools
//   /api/partner/v1/packages-ai/* partner API (scope "packages")

import { Hono } from "hono";
import type { Env, Variables } from "../types.js";
import { requirePartnerScope } from "../middleware/partner-api-key.js";

export const packageAiPublicRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const packageAiAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const packageAiPartnerRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
packageAiPartnerRoutes.use("*", requirePartnerScope("packages"));
