import { describe, expect, it } from "vitest";
import { MeResponseSchema } from "@kripa/shared";
import { accessLogoutUrl, isAdminActor, parseAdminEmails } from "../src/auth";
import type { Env } from "../src/env";

function env(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    ...overrides,
  };
}

describe("admin role parsing", () => {
  it("splits, trims, lowercases and ignores empty entries", () => {
    const emails = parseAdminEmails(" RGoutham@Kripa.tech, ,surya@kripa.tech ");
    expect([...emails].sort()).toEqual(["rgoutham@kripa.tech", "surya@kripa.tech"]);
  });

  it("returns an empty set when ADMIN_EMAILS is missing", () => {
    expect(parseAdminEmails(undefined).size).toBe(0);
  });
});

describe("isAdminActor", () => {
  it("admits configured admin emails regardless of case", () => {
    const e = env({ ADMIN_EMAILS: "rgoutham@kripa.tech,surya@kripa.tech" });
    expect(isAdminActor(e, { email: "Surya@Kripa.tech", mode: "access" })).toBe(true);
  });

  it("treats other authenticated emails as reviewers", () => {
    const e = env({ ADMIN_EMAILS: "rgoutham@kripa.tech,surya@kripa.tech" });
    expect(isAdminActor(e, { email: "staff@kripa.tech", mode: "access" })).toBe(false);
  });

  it("treats dev bypass actors as admins in development", () => {
    const e = env({ ENVIRONMENT: "development", AUTH_DEV_BYPASS: "true", ADMIN_EMAILS: "" });
    expect(isAdminActor(e, { email: "dev@kripa.local", mode: "dev" })).toBe(true);
  });

  it("does not grant admin to a dev actor without dev bypass", () => {
    const e = env({ ENVIRONMENT: "production", ADMIN_EMAILS: "" });
    expect(isAdminActor(e, { email: "dev@kripa.local", mode: "dev" })).toBe(false);
  });
});

describe("accessLogoutUrl", () => {
  it("builds the Access logout URL from the team domain", () => {
    const e = env({ CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", CF_ACCESS_AUD: "aud" });
    expect(accessLogoutUrl(e)).toBe("https://team.cloudflareaccess.com/cdn-cgi/access/logout");
  });

  it("is null when Access is not configured", () => {
    expect(accessLogoutUrl(env())).toBeNull();
  });
});

describe("MeResponseSchema", () => {
  it("accepts an admin response with logout URL", () => {
    const parsed = MeResponseSchema.parse({
      actor: { email: "rgoutham@kripa.tech", mode: "access" },
      role: "admin",
      logoutUrl: "https://team.cloudflareaccess.com/cdn-cgi/access/logout",
    });
    expect(parsed.role).toBe("admin");
  });

  it("accepts a local dev reviewer response without logout URL", () => {
    const parsed = MeResponseSchema.parse({
      actor: { email: "dev@kripa.local", mode: "dev" },
      role: "reviewer",
      logoutUrl: null,
    });
    expect(parsed.role).toBe("reviewer");
  });
});
