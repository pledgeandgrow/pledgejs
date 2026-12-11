import { useRouter } from 'pledgestack/client';
import { Image } from "pledgestack/image";
import { Inter } from 'pledgestack/font';
import { Link } from 'pledgestack/client';
import { NextResponse } from 'pledgestack/server';
import { headers } from 'pledgestack/server';
import { cookies } from 'pledgestack/server';
import { useState } from 'react';

export default function Page() {
  return <Link href="/">home</Link>;
}
