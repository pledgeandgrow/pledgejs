import { DocPage, metadataFor, slugOf, slugsUnder } from '../../../lib/site';

export const hydration = 'none';

export function generateStaticParams() {
  return slugsUnder('/security');
}

export function generateMetadata(props: unknown) {
  return metadataFor(`/security/${slugOf(props)}`);
}

export default function Page(props: { params: { slug: string } }) {
  return <DocPage route={`/security/${slugOf(props)}`} />;
}
