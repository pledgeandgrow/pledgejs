// Head is handled by app/head.tsx in PledgeStack;
// Use native <script> tags in PledgeStack;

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
