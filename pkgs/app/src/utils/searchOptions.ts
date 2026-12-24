/**
 * The options whose label contains `query`, in any case. A label that equals the query comes first, then the labels
 * that start with it. The rest keep their order.
 */
export function searchOptions<Option extends { label: string }>(options: readonly Option[], query: string): Option[] {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") return [...options];
  const groups: Option[][] = [[], [], []];
  for (const option of options) {
    const label = option.label.toLowerCase();
    if (label === wanted) groups[0]!.push(option);
    else if (label.startsWith(wanted)) groups[1]!.push(option);
    else if (label.includes(wanted)) groups[2]!.push(option);
  }
  return groups.flat();
}
