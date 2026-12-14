export default function Post({ post }) {
  return <h1>{post.title}</h1>;
}

// TODO: Move data fetching into the component body (server component)
// Converted from getServerSideProps:
async function fetchData(params: Record<string, string>, searchParams: Record<string, string>) {

  const res = await fetch(`https://api.example.com/posts/${params.id}?q=${searchParams.q}`);
  const post = await res.json();
  return { props: { post } };
}
