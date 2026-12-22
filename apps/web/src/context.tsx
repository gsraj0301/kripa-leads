import { createContext, useContext } from "react";
import type { MeResponse, Run, Settings } from "@kripa/shared";

export interface AppDataValue {
  me: MeResponse;
  settings: Settings;
  setSettings: (settings: Settings) => void;
  runs: Run[];
  refreshRuns: () => Promise<void>;
}

export const AppDataContext = createContext<AppDataValue | null>(null);

export function useAppData(): AppDataValue {
  const value = useContext(AppDataContext);
  if (!value) throw new Error("AppDataContext is not available.");
  return value;
}
