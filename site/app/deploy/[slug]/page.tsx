import { DocPage, metadataFor, slugOf, slugsUnder } from '../../../lib/site';

export const hydration = 'none';

export function generateStaticParams() {
  return slugsUnder('/deploy');
}

export function generateMetadata(props: unknown) {
  return metadataFor(`/deploy/${slugOf(props)}`);
}

export default function Page(props: { params: { slug: string } }) {
  return <DocPage route={`/deploy/${slugOf(props)}`} />;
}
