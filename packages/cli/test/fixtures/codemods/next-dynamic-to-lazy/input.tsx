import dynamic from 'next/dynamic';

const Chart = dynamic(() => import('./chart'));
const Map = dynamic(() => import('./map'), { ssr: false });

export default function Dashboard() {
  return <div><Chart /><Map /></div>;
}
