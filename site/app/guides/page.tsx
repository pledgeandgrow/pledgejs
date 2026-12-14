import { DocPage, metadataFor } from '../../lib/site';

export const hydration = 'none';
export const metadata = metadataFor('/guides');

export default function Page() {
  return <DocPage route="/guides" />;
}
