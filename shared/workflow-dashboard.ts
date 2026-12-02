export type DashboardScope =
  | { scope: "mine" }
  | { scope: "system" }
  | { scope: "project"; projectId: string };

export const dashboardPeriods = {
  "24h": { label: "最近 24 小时", hours: 24, bucketHours: 1 },
  "7d": { label: "最近 7 天", hours: 168, bucketHours: 24 },
  "30d": { label: "最近 30 天", hours: 720, bucketHours: 24 },
} as const;

export type DashboardPeriod = keyof typeof dashboardPeriods;
