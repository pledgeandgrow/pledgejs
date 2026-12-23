/** What shoppers read for the values stored in the database. */
export const CATEGORY = { electronics: 'Electronics', home: 'Home', sports: 'Sports', accessories: 'Accessories' } as const;

export const ORDER_STATUS = {
  pending: { color: 'yellow', text: 'We are waiting for the payment provider to confirm your payment. Reload this page in a moment.' },
  processing: { color: 'yellow', text: 'You are done here. Your bank still has to confirm the payment, which can take a few days.' },
  paid: { color: 'green', text: 'Your payment was received. Thank you!' },
  failed: { color: 'red', text: 'The payment was not completed, and nothing was charged. Your cart is unchanged if you want to try again.' },
  refunded: { color: 'blue', text: 'The full amount was refunded.' },
} as const;

/** For the customer, in place of the text above, while staff look into an order. */
export const ORDER_PROBLEM = 'Your payment arrived, but the shop has to check this order before it can go on.';

export function stockText(stock: number): string {
  if (stock === 0) return 'Sold out';
  return stock <= 5 ? `Only ${stock} left` : 'In stock';
}
