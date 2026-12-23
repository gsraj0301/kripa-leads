import { Hono } from "hono";
import { ensureSettings, getEnabledSegments } from "@kripa/db";
import type { MeResponse, SegmentsResponse } from "@kripa/shared";
import { getUsageResponse } from "../usage";
import type { AppEnv } from "../env";
import { accessLogoutUrl, isAdminActor, requireAdmin } from "../auth";

export const metaRoutes = new Hono<AppEnv>();

metaRoutes.get("/me", (c) => {
  const actor = c.get("actor");
  const role = isAdminActor(c.env, actor) ? "admin" : "reviewer";
  const logoutUrl = actor.mode === "access" ? accessLogoutUrl(c.env) : null;
  return c.json({ actor, role, logoutUrl } satisfies MeResponse);
});

metaRoutes.get("/segments", async (c) => {
  const segments = await getEnabledSegments(c.env.DB);
  return c.json({ segments } satisfies SegmentsResponse);
});

metaRoutes.get("/usage", requireAdmin, async (c) => {
  const settings = await ensureSettings(c.env.DB);
  const response = await getUsageResponse(c.env.DB, settings);
  return c.json(response);
});
