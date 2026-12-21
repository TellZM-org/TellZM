export const SORT_ORDER_GAP = 1000;
const MIN_GAP = 0.01;

export function computeAppendSortOrder(existingMax: number | null): number {
  return (existingMax ?? 0) + SORT_ORDER_GAP;
}

export function computeInsertSortOrder(a: number, b: number): number {
  return (a + b) / 2;
}

export function needsRebalance(a: number, b: number): boolean {
  return Math.abs(b - a) < MIN_GAP;
}

export function rebalanceSortOrders(items: { id: string; sortOrder: number }[]): { id: string; sortOrder: number }[] {
  const sorted = [...items].sort((x, y) => x.sortOrder - y.sortOrder);
  return sorted.map((item, index) => ({
    id: item.id,
    sortOrder: (index + 1) * SORT_ORDER_GAP,
  }));
}
