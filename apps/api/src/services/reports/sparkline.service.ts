import type { PrismaClient } from "@prisma/client";
import type { WidgetConfig, NumberTileEnhanced, GoalTrackerData } from "@axon/shared-types";

type ScalarResult = { value: number; label: string };
type DailyQueryFn = (prisma: PrismaClient, workspaceId: string, userId: string, config: WidgetConfig, dateRange: { gte: Date; lte: Date }) => Promise<number>;

function getDateRange(config: WidgetConfig): { gte: Date; lte: Date } {
  if (config.timeRange.from && config.timeRange.to) {
    return { gte: new Date(config.timeRange.from), lte: new Date(config.timeRange.to) };
  }
  const presetDays: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
  const days = presetDays[config.timeRange.preset ?? "30d"] ?? 30;
  const now = new Date();
  return { gte: new Date(now.getTime() - days * 86400000), lte: now };
}

export async function enhanceWithSparkline(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
  baseResult: ScalarResult,
  dailyQuery: DailyQueryFn,
): Promise<NumberTileEnhanced> {
  const range = getDateRange(config);
  const days = Math.ceil((range.lte.getTime() - range.gte.getTime()) / 86400000);
  const sparkline: number[] = [];

  for (let i = 0; i < Math.min(days, 30); i++) {
    const dayStart = new Date(range.gte.getTime() + i * 86400000);
    const dayEnd = new Date(dayStart.getTime() + 86400000);
    const val = await dailyQuery(prisma, workspaceId, userId, config, { gte: dayStart, lte: dayEnd });
    sparkline.push(val);
  }

  const previousRange = {
    gte: new Date(range.gte.getTime() - days * 86400000),
    lte: range.gte,
  };
  let previousValue: number | null = null;
  try {
    const prevConfig = { ...config, timeRange: { from: previousRange.gte.toISOString(), to: previousRange.lte.toISOString() } };
    previousValue = await dailyQuery(prisma, workspaceId, userId, prevConfig, previousRange);
  } catch { /* ignore */ }

  let delta: number | null = null;
  let deltaPercent: number | null = null;
  let direction: "up" | "down" | "flat" | "new" = "flat";

  if (previousValue !== null) {
    delta = baseResult.value - previousValue;
    if (previousValue === 0) {
      direction = baseResult.value > 0 ? "new" : "flat";
    } else {
      deltaPercent = Math.round((delta / previousValue) * 1000) / 10;
      direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
    }
  }

  return {
    value: baseResult.value,
    label: baseResult.label,
    sparkline,
    previousValue,
    delta,
    deltaPercent,
    direction,
  };
}

export function computeGoalTracker(
  current: number,
  target: number,
  sparkline: number[],
  label: string,
  targetDate?: string,
): GoalTrackerData {
  const percentage = target > 0 ? Math.round((current / target) * 100) : 0;
  let cumulative = 0;
  const burnUp = sparkline.map((v, i) => {
    cumulative += v;
    return { x: `Day ${i + 1}`, y: cumulative };
  });

  const daysElapsed = sparkline.length || 1;
  const velocity = Math.round((current / daysElapsed) * 100) / 100;
  let projectedDate: string | undefined;

  if (velocity > 0 && current < target) {
    const remaining = target - current;
    const daysToGo = Math.ceil(remaining / velocity);
    const projected = new Date(Date.now() + daysToGo * 86400000);
    projectedDate = projected.toISOString().slice(0, 10);
  }

  return { current, target, percentage, burnUp, projectedDate, velocity, label };
}
