import Head from 'next/head';
import Script from 'next/script';

export default function Page({ stars }) {
  return (
    <>
      <Head>
        <title>Stars</title>
      </Head>
      <Script src="/analytics.js"></Script>
      <p>{stars}</p>
    </>
  );
}

Page.getInitialProps = async function (ctx) {
  const res = await fetch('https://api.github.com/repos/x/y');
  const json = await res.json();
  return { stars: json.stargazers_count };
}
