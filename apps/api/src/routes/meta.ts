import { Hono } from "hono";
import { getEnabledSegments } from "@kripa/db";
import type { MeResponse, SegmentsResponse } from "@kripa/shared";
import type { AppEnv } from "../env";
import { accessLogoutUrl, isAdminActor } from "../auth";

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
