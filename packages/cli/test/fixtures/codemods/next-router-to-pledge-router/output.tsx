import { useRouter } from 'pledgestack/client';
import { usePathname, useSearchParams } from 'pledgestack/client';
import { Link } from 'pledgestack/client';
import { Inter } from 'pledgestack/font';
import localFont from 'pledgestack/font';
import { headers } from 'pledgestack/server';
import { cookies } from 'pledgestack/server';
import { NextResponse } from 'pledgestack/server';

export default function Nav() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return <Link href="/next" onClick={() => router.navigate('/next')}>{pathname}{params.get('q')}</Link>;
}
