import { fileURLToPath } from 'node:url';
import adapter from '@sveltejs/adapter-static';

/** @type {import('@sveltejs/kit').Config} */
const config = {
  kit: {
    env: { dir: fileURLToPath(new URL('../../', import.meta.url)), publicPrefix: 'PUBLIC_' },
    adapter: adapter({
      pages: 'dist',
      assets: 'dist',
      fallback: 'index.html',
      strict: true
    }),
    output: {
      bundleStrategy: 'inline'
    },
    router: {
      type: 'hash'
    },
    paths: {
      relative: true
    }
  }
};

export default config;
