import { DocPage, metadataFor, slugOf, slugsUnder } from '../../../lib/site';

export const hydration = 'none';

export function generateStaticParams() {
  return slugsUnder('/guides');
}

export function generateMetadata(props: unknown) {
  return metadataFor(`/guides/${slugOf(props)}`);
}

export default function Page(props: { params: { slug: string } }) {
  return <DocPage route={`/guides/${slugOf(props)}`} />;
}
