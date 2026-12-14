import { lazy } from 'react';

const Chart = lazy(() => import('./chart'));
const Map = lazy(() => import('./map'));

export default function Dashboard() {
  return <div><Chart /><Map /></div>;
}
