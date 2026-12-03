import { fileURLToPath } from 'node:url';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';

const envDir = fileURLToPath(new URL('../../', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, 'SERVICE_ROAD_');
  const apiTarget = env.SERVICE_ROAD_API_TARGET || 'http://127.0.0.1:8080';
  const controlTarget = env.SERVICE_ROAD_CONTROL_TARGET || 'http://127.0.0.1:8787';

  return {
    envDir,
    plugins: [sveltekit()],
    server: {
      proxy: {
        '/health': { target: apiTarget, changeOrigin: true },
        '/v1': { target: apiTarget, changeOrigin: true },
        '/control': {
          target: controlTarget,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/control/, '')
        }
      }
    },
    build: {
      target: 'es2022'
    }
  };
});
