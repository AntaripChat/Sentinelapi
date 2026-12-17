import Link from 'next/link';
import { ThemeToggle } from '@/components/theme-toggle';

const FEATURES = [
  {
    title: 'See how your API behaves',
    text: 'Requests, errors and response times for every endpoint, split by environment.',
  },
  {
    title: 'Find weak configuration',
    text: 'Each finding shows what was observed, why it matters and how to fix it.',
  },
  {
    title: 'Know why an alert fired',
    text: 'Alerts state the pattern and the threshold. Unusual traffic is not called an attack.',
  },
];

const COLLECTED = [
  'Method',
  'Route pattern, such as /users/:id',
  'Status code',
  'Duration',
  'Time',
];
const NEVER_READ = [
  'Request and response bodies',
  'Query strings',
  'Cookie values',
  'Authorization header values',
];

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="font-medium">{title}</h3>
      <ul className="mt-3 divide-y divide-line border-y border-line text-muted">
        {items.map((item) => (
          <li key={item} className="py-2">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function LandingPage() {
  return (
    <div className="mx-auto max-w-5xl px-5 sm:px-8">
      <header className="flex items-center justify-between py-5">
        <span className="font-semibold">SentinelAPI</span>
        <div className="flex items-center gap-4">
          <Link href="/login" className="text-sm underline">
            Sign in
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main>
        <section className="max-w-3xl py-16 sm:py-24">
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            Secure your APIs. Monitor everything.
          </h1>
          <p className="mt-6 max-w-xl text-lg text-muted">
            Monitoring and security checks for Node.js APIs, set up with one Fastify plugin.
          </p>
          <p
            role="note"
            className="mt-8 inline-block rounded-md border border-line bg-surface px-4 py-3 text-sm"
          >
            In development. Monitoring and alerts work. Security checks are still being built, and
            the plugin is not published yet.
          </p>
        </section>

        <section aria-labelledby="features" className="border-t border-line py-14">
          <h2 id="features" className="text-2xl font-semibold">
            What it does
          </h2>
          <dl className="mt-8 grid gap-8 sm:grid-cols-3">
            {FEATURES.map((feature) => (
              <div key={feature.title}>
                <dt className="font-medium">{feature.title}</dt>
                <dd className="mt-2 text-muted">{feature.text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section aria-labelledby="privacy" className="border-t border-line py-14">
          <h2 id="privacy" className="text-2xl font-semibold">
            What the plugin collects
          </h2>
          <div className="mt-8 grid gap-10 sm:grid-cols-2">
            <List title="Collected" items={COLLECTED} />
            <List title="Never read" items={NEVER_READ} />
          </div>
        </section>
      </main>

      <footer className="border-t border-line py-8 text-sm text-muted">SentinelAPI</footer>
    </div>
  );
}
