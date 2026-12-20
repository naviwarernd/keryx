import Image from "next/image";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-6 py-16">
      <Image
        src="/brand/keryx-horizontal-primary.svg"
        alt="Keryx"
        width={520}
        height={128}
        priority
        unoptimized
        className="h-auto w-64"
      />
      <h1 className="text-3xl font-bold sm:text-4xl">Make your message seen.</h1>
      <p className="text-lg">
        Keryx is preparing wall and indoor screen advertising. This website is not open for
        enquiries yet.
      </p>
    </main>
  );
}
