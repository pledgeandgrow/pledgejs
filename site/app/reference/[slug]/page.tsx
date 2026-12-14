import { DocPage, metadataFor, slugOf, slugsUnder } from '../../../lib/site';

export const hydration = 'none';

export function generateStaticParams() {
  return slugsUnder('/reference');
}

export function generateMetadata(props: unknown) {
  return metadataFor(`/reference/${slugOf(props)}`);
}

export default function Page(props: { params: { slug: string } }) {
  return <DocPage route={`/reference/${slugOf(props)}`} />;
}
