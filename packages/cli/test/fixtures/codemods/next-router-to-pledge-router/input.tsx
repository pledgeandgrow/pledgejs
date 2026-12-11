import { useRouter } from 'next/router';
import { usePathname, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Inter } from 'next/font/google';
import localFont from 'next/font/local';
import { headers } from 'next/headers';
import { cookies } from 'next/cookies';
import { NextResponse } from 'next/server';

export default function Nav() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return <Link href="/next" onClick={() => router.push('/next')}>{pathname}{params.get('q')}</Link>;
}
