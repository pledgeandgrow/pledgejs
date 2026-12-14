import { useRouter } from 'next/navigation';
import Image from "next/image";
import { Inter } from 'next/font';
import Link from 'next/link';
import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { cookies } from 'next/cookies';
import { useState } from 'react';

export default function Page() {
  return <Link href="/">home</Link>;
}
