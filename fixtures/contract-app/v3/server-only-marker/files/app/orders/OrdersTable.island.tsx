import { billingKey } from '../../lib/billing';
export default function OrdersTable(): string {
  return `orders-table ${billingKey.length}`;
}
