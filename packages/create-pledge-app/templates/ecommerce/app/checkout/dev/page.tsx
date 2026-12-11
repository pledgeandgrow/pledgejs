/** Stand-in for a hosted payment page while developing (devProvider). */
export default function DevCheckoutPage({ searchParams }: { searchParams: Record<string, string> }) {
  const ref = /^[A-Za-z0-9-]{1,64}$/.test(searchParams.ref ?? '') ? searchParams.ref : 'unknown';
  return (
    <div className="container">
      <h2 className="section-title">Development checkout</h2>
      <p>Order reference <code>{ref}</code>. In production your payment provider hosts this page and confirms payment
        through the signed webhook at <code>/api/webhooks/payments</code>.</p>
    </div>
  );
}
