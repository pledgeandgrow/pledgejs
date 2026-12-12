import { GET } from '../api/orders/route';
export default function OrdersTable(): string {
  return `orders-table ${typeof GET}`;
}
