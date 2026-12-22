import {
  countQueuedRuns,
  ensureBudgetDay,
  ensureSettings,
  getGeoapifyDailyUsage,
  getGroqUsageOnDate,
  nextUtcReset,
  utcDayKey,
} from "@kripa/db";
import type { Settings, UsageResponse } from "@kripa/shared";

export async function getUsageResponse(
  db: D1Database,
  settings: Settings,
  now = new Date(),
): Promise<UsageResponse> {
  const day = utcDayKey(now);
  const actualToday = utcDayKey();
  await ensureBudgetDay(db, day, { seedCurrentDay: day === actualToday, now });
  const [geoapify, groqUsed, queuedRuns] = await Promise.all([
    getGeoapifyDailyUsage(db, {
      day,
      dailyBudget: settings.discovery.dailyCreditBudget,
      resetsAt: nextUtcReset(now),
    }),
    getGroqUsageOnDate(db, day),
    countQueuedRuns(db),
  ]);
  const dailyTokenBudget = settings.extraction.dailyTokenBudget;
  return {
    usage: {
      geoapify,
      groq: {
        dailyTokenBudget,
        used: groqUsed,
        remaining: Math.max(0, dailyTokenBudget - groqUsed),
      },
      queuedRuns,
    },
  };
}
