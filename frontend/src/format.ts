/** "2024-09" → "Sep 2024". */
export function formatMonth(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number)
  return new Date(year, monthNumber - 1).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
}

/** Newest first by start month, then by creation time. */
export function byStartDateDescending(
  a: { startDate: string; createdAt: { toMillis(): number } | null },
  b: { startDate: string; createdAt: { toMillis(): number } | null },
): number {
  if (a.startDate !== b.startDate) return a.startDate < b.startDate ? 1 : -1
  return (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0)
}
