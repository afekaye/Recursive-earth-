import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

function walkFiles(dir: string, rootDir: string, out: Record<string, string>) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, out);
    } else if (/\.(html|js|css)$/i.test(entry.name)) {
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      const sha = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      out[rel] = sha;
    }
  }
}

export default defineConfig(() => {
  return {
    build: {
      sourcemap: false,
      minify: 'oxc' as const,
      rolldownOptions: {
        output: {
          minify: {
            compress: {
              dropConsole: true,
              dropDebugger: true,
            },
          },
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ and seals hardened production bundle hashes
      {
        name: 'copy-unbundled-src-assets-and-integrity',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          if (fs.existsSync(distDir)) {
            const hashes: Record<string, string> = {};
            walkFiles(distDir, distDir, hashes);
            fs.writeFileSync(
              path.join(distDir, '.re-build-integrity.json'),
              JSON.stringify(
                {
                  generated_at: new Date().toISOString(),
                  files: hashes,
                },
                null,
                2
              ),
              'utf8'
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
