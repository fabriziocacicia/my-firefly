export function reconcileVisibleStoreIds(
  visibleIds: number[],
  knownIds: number[] | null,
  nextIds: number[]
): number[] {
  if (knownIds === null) return nextIds;
  const retained = visibleIds.filter(id => nextIds.includes(id));
  const added = nextIds.filter(id => !knownIds.includes(id));
  const reconciled = [...retained, ...added];
  return reconciled.length === 0 && visibleIds.length > 0 ? nextIds : reconciled;
}
