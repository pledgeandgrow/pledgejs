// Stands in for pledgestack/client in the contract fixture (no node_modules).
type Routes = Record<string, { type: string; component: unknown }>;
const g = globalThis as unknown as { __pledgeRoutes?: string[]; __pledgeIslands?: string[]; __pledgeRuntime?: boolean };
export function hydrateRouteEntry(routes: Routes): void {
  g.__pledgeRoutes = Object.keys(routes);
}
export function mountIsland(name: string, _component: unknown): number {
  (g.__pledgeIslands ??= []).push(name);
  return 1;
}
export function initPledgeHydration(): void {
  g.__pledgeRuntime = true;
}
