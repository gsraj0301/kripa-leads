import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { MiddlewareHandler } from "hono";
import { HttpError } from "./http";
import { isDevBypass, normalizeTeamDomain, readAccessConfig, type AppEnv, type Env } from "./env";

const remoteKeySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function remoteKeySet(teamDomain: string): ReturnType<typeof createRemoteJWKSet> {
  const cached = remoteKeySets.get(teamDomain);
  if (cached) return cached;
  const created = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
  remoteKeySets.set(teamDomain, created);
  return created;
}

export interface VerifyOptions {
  teamDomain: string;
  audience: string;
  keySet?: JWTVerifyGetKey;
}

export async function verifyAccessJwt(token: string, options: VerifyOptions) {
  const keySet = options.keySet ?? remoteKeySet(options.teamDomain);
  const { payload } = await jwtVerify(token, keySet, {
    issuer: options.teamDomain,
    audience: options.audience,
  });
  return payload;
}

export const requireActor: MiddlewareHandler<AppEnv> = async (c, next) => {
  const env = c.env;

  if (env.AUTH_DEV_BYPASS === "true" && env.ENVIRONMENT !== "development") {
    throw new HttpError(
      500,
      "auth_misconfigured",
      "AUTH_DEV_BYPASS is only allowed when ENVIRONMENT=development.",
    );
  }

  if (isDevBypass(env)) {
    c.set("actor", {
      email: env.DEV_ACTOR_EMAIL?.trim() || "dev@kripa.local",
      mode: "dev",
    });
    await next();
    return;
  }

  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token) {
    throw new HttpError(401, "unauthenticated", "Missing Cloudflare Access token.");
  }

  const access = readAccessConfig(env);
  if (!access) {
    throw new HttpError(500, "auth_misconfigured", "Cloudflare Access is not configured.");
  }

  let payload;
  try {
    payload = await verifyAccessJwt(token, access);
  } catch {
    throw new HttpError(401, "unauthenticated", "Invalid or expired Cloudflare Access token.");
  }

  const email = typeof payload.email === "string" ? payload.email : null;
  if (!email) {
    throw new HttpError(401, "unauthenticated", "Access token does not contain an email.");
  }

  c.set("actor", { email, mode: "access" });
  await next();
};

export function parseAdminEmails(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAdminActor(env: Env, actor: { email: string; mode: "access" | "dev" }): boolean {
  if (actor.mode === "dev" && isDevBypass(env)) return true;
  return parseAdminEmails(env.ADMIN_EMAILS).has(actor.email.trim().toLowerCase());
}

export function accessLogoutUrl(env: Env): string | null {
  const access = readAccessConfig(env);
  if (!access) return null;
  return `${normalizeTeamDomain(access.teamDomain)}/cdn-cgi/access/logout`;
}

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const actor = c.get("actor");
  if (!actor) {
    throw new HttpError(401, "unauthenticated", "Sign in to continue.");
  }
  if (!isAdminActor(c.env, actor)) {
    throw new HttpError(403, "admin_required", "Only an admin can perform this action.");
  }
  await next();
};
