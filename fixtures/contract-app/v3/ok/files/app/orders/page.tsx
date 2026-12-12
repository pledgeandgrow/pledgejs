import OrdersTable from './OrdersTable.island';

export const capabilities = ['db'] as const;
export const hydration = 'islands';

export default function Orders(): string {
  return `orders ${OrdersTable()}`;
}
