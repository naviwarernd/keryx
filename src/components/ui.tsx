import Link from "next/link";
import type { ReactNode } from "react";

export function Container({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8 ${className}`}>{children}</div>;
}

type ButtonLinkProps = {
  href: string;
  children: ReactNode;
  variant?: "primary" | "secondary" | "light";
  className?: string;
};

const variants = {
  primary: "bg-teal text-white hover:bg-midnight border-2 border-teal hover:border-midnight",
  secondary: "bg-transparent text-midnight border-2 border-midnight hover:bg-midnight hover:text-cream",
  light: "bg-transparent text-cream border-2 border-cream hover:bg-cream hover:text-midnight",
} as const;

export function ButtonLink({ href, children, variant = "primary", className = "" }: ButtonLinkProps) {
  return (
    <Link
      href={href}
      className={`touch-target inline-flex items-center justify-center rounded-md px-5 py-3 text-center font-semibold transition-colors ${variants[variant]} ${className}`}
    >
      {children}
    </Link>
  );
}

export function PageHeader({ title, intro, eyebrow }: { title: string; intro: string; eyebrow?: string }) {
  return (
    <section className="on-dark bg-midnight text-cream">
      <Container className="py-12 sm:py-16">
        {eyebrow ? <p className="mb-3 text-sm font-semibold uppercase tracking-wider text-turquoise">{eyebrow}</p> : null}
        <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl">{title}</h1>
        <p className="mt-4 max-w-2xl text-lg text-cream">{intro}</p>
      </Container>
    </section>
  );
}

export function Section({
  title,
  children,
  id,
  tone = "cream",
}: {
  title?: string;
  children: ReactNode;
  id?: string;
  tone?: "cream" | "white";
}) {
  return (
    <section id={id} aria-labelledby={id && title ? `${id}-heading` : undefined} className={tone === "white" ? "bg-white" : ""}>
      <Container className="py-12 sm:py-16">
        {title ? (
          <h2 id={id ? `${id}-heading` : undefined} className="mb-6 max-w-3xl text-3xl font-bold leading-tight">
            {title}
          </h2>
        ) : null}
        <div className="max-w-3xl space-y-4">{children}</div>
      </Container>
    </section>
  );
}

export function Card({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-lg border border-midnight/15 bg-white p-6 ${className}`}>
      <h3 className="mb-2 text-xl font-bold">{title}</h3>
      <div className="space-y-3">{children}</div>
    </div>
  );
}
