// Products live in site settings (not a D1 table), so per-category counts are
// derived on the client. Same rule as StorePage: enabled, named products in
// the category or in any enabled descendant category.

type CategoryLike = { id: string; enabled: boolean; parentId?: string | null };
type ProductLike = { enabled: boolean; name: string; categoryId?: string };

export function countProductsByCategory(categories: CategoryLike[], products: ProductLike[]): Record<string, number> {
  const cats = categories.filter((c) => c.enabled);
  const childrenOf = new Map<string, string[]>();
  for (const c of cats) {
    if (!c.parentId) continue;
    childrenOf.set(c.parentId, [...(childrenOf.get(c.parentId) || []), c.id]);
  }
  const direct: Record<string, number> = {};
  for (const p of products) {
    if (p.enabled && p.name && p.categoryId) direct[p.categoryId] = (direct[p.categoryId] || 0) + 1;
  }
  const counts: Record<string, number> = {};
  for (const c of cats) {
    let total = 0;
    const seen = new Set<string>();
    const stack = [c.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue; // guard against parentId cycles
      seen.add(id);
      total += direct[id] || 0;
      stack.push(...(childrenOf.get(id) || []));
    }
    counts[c.id] = total;
  }
  return counts;
}
