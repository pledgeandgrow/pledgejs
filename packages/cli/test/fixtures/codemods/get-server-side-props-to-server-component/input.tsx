export default function Post({ post }) {
  return <h1>{post.title}</h1>;
}

export async function getServerSideProps(context: { params: { id: string } }) {
  const res = await fetch(`https://api.example.com/posts/${context.params.id}?q=${context.query.q}`);
  const post = await res.json();
  return { props: { post } };
}
