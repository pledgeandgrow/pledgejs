export default function Post({ post }) {
  return <h1>{post.title}</h1>;
}

export async function getStaticPaths() {
  return {
    paths: [{ params: { id: '1' } }, { params: { id: '2' } }],
    fallback: false,
  };
}

export async function getStaticProps(context: { params: { id: string } }) {
  const post = await load(context.params.id);
  return { props: { post } };
}
