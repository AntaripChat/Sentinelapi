import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  // The monorepo root, so the standalone build includes workspace files.
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,
  poweredByHeader: false,
  // Nginx does this in every other setup. It keeps web and API on one origin.
  rewrites: () =>
    Promise.resolve(
      process.env.NODE_ENV === 'development'
        ? [{ source: '/api/:path*', destination: 'http://127.0.0.1:4100/api/:path*' }]
        : [],
    ),
};

export default config;
