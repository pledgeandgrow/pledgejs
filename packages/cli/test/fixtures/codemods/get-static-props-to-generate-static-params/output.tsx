export default function Post({ post }) {
  return <h1>{post.title}</h1>;
}

export async function generateStaticParams() {
  return [{ params: { id: '1' } }, { params: { id: '2' } }].map((p) => p.params);
}

// TODO(pledge codemod): call this from the page (a server component) instead of getStaticProps.
async function getStaticData(context: { params: { id: string } }) {
  const post = await load(context.params.id);
  return { props: { post } };
}
