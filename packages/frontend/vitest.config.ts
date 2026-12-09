import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
      // Pin to a negative-offset zone. Date-only values ('YYYY-MM-DD') parse as
      // UTC midnight and render a day early west of UTC, so a suite running in
      // UTC cannot see that class of bug at all. CI runs UTC by default.
      env: { TZ: 'America/New_York' },
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
      coverage: {
        provider: 'v8',
        include: ['src/hooks/**', 'src/api/**'],
      },
    },
  }),
);
