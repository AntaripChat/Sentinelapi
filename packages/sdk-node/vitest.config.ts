import { defineConfig } from 'vitest/config';

const shared = {
  resolve: { conditions: ['source'] },
  ssr: { resolve: { conditions: ['source'] } },
};

export default defineConfig({
  test: {
    projects: [
      { ...shared, test: { name: 'unit', include: ['test/sdk.test.ts'] } },
      {
        ...shared,
        test: { name: 'package', include: ['test/package.test.ts'], testTimeout: 120_000 },
      },
    ],
  },
});
