import type { ReactNode } from 'react';
import { cookies } from 'pledgestack/server';
import './globals.css';
import { DemoBar } from './DemoBar';
import { requireContext } from './lib/app';
import { CART_COOKIE, countItems, parseCart } from './lib/cart';
import { permissions } from './lib/permissions';

export const metadata = {
  title: 'ShopWave',
  description: 'Headphones, kitchen helpers, running shoes and more.',
  openGraph: { type: 'website' },
};

export const viewport = { width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Shoppers see the shop; the admin links appear only for staff and admins.
  const { user } = await requireContext();
  const items = countItems(parseCart((await cookies())[CART_COOKIE]));
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <nav className="nav" aria-label="Main">
          <a href="/" className="nav-brand">ShopWave</a>
          <div className="nav-links">
            <a href="/">Shop</a>
            <a href="/cart">Cart{items > 0 && <> ({items}<span className="visually-hidden"> items</span>)</>}</a>
            <a href="/orders">Your orders</a>
            {permissions.can(user, 'products.manage') && <a href="/admin/products">Inventory</a>}
            {permissions.can(user, 'orders.read') && <a href="/admin/orders">All orders</a>}
          </div>
        </nav>
        <main id="main" tabIndex={-1}>{children}</main>
        <footer className="footer">
          <DemoBar role={user.role} />
          <p>© {new Date().getFullYear()} ShopWave · Built with <a href="https://github.com/pledgeandgrow/pledgejs">PledgeStack</a></p>
        </footer>
      </body>
    </html>
  );
}
