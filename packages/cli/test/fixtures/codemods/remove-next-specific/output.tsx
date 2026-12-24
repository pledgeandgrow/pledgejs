// Head is handled by app/head.tsx in PledgeJS;
// Use native <script> tags in PledgeJS;

export default function Page({ stars }) {
  return (
    <>
      <>
        <title>Stars</title>
      </>
      <script src="/analytics.js"></script>
      <p>{stars}</p>
    </>
  );
}

// TODO: Convert getInitialProps to server component data fetching
