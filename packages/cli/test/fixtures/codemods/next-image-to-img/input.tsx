import Image from 'next/image';

export default function Hero() {
  return (
    <div>
      <Image src="/hero.png" alt="Hero" width={640} height={480} />
      <Image src="/bg.png" alt="" fill sizes="100vw" priority />
      <Image src="/blur.png" alt="b" placeholder="blur" blurDataURL="data:," width={10} height={10} />
    </div>
  );
}
