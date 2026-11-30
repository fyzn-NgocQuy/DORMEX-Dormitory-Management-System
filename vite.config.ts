import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {ALL_HTML_PAGES, type HtmlPageDef} from './src/utils/htmlPages';

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderHtmlPage(page: HtmlPageDef, cssHref: string, jsSrc: string): string {
  const safeTitle = escapeHtmlAttr(page.title);
  const safeDesc = escapeHtmlAttr(page.description);
  return `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle}</title>
    <meta name="description" content="${safeDesc}" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta property="og:type" content="website" />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap"
      rel="stylesheet"
    />
    <link rel="stylesheet" href="${cssHref}" />
  </head>
  <body class="bg-white text-slate-900 antialiased">
    <div id="root"></div>
    <script defer src="${jsSrc}"></script>
  </body>
</html>
`;
}

export default defineConfig(() => {
  return {
    base: './',
    build: {
      rollupOptions: {
        input: path.resolve(__dirname, 'vite-entry.html'),
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/, compiles standalone IIFE JS+CSS,
      // and generates pure HTML5 .html pages in both dist/ and project root
      // so every page works directly via file://, Live Server, or static web hosting.
      {
        name: 'copy-assets-and-generate-multipage-html',
        apply: 'build',
        async closeBundle(error?: Error): Promise<void> {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }

          const builtEntryHtmlPath = path.join(distDir, 'vite-entry.html');
          const distAssetsDir = path.join(distDir, 'assets');
          if (!fs.existsSync(builtEntryHtmlPath) || !fs.existsSync(distAssetsDir)) {
            return;
          }

          const html = fs.readFileSync(builtEntryHtmlPath, 'utf8');
          const entryJsMatch = html.match(
            /<script\s+type="module"[^>]*src="([^"]+\.js)"[^>]*><\/script>/i
          );
          if (!entryJsMatch) {
            return;
          }

          const relJsPath = entryJsMatch[1].replace(/^\.\//, '');
          const absEntryJsPath = path.join(distDir, relJsPath);
          if (!fs.existsSync(absEntryJsPath)) {
            return;
          }

          const esbuild = await import('esbuild');
          const standaloneJsOut = path.join(distAssetsDir, 'dormex-standalone.js');
          esbuild.buildSync({
            entryPoints: [absEntryJsPath],
            bundle: true,
            format: 'iife',
            minify: true,
            outfile: standaloneJsOut,
          });

          const cssMatches = Array.from(
            html.matchAll(/<link\s+rel="stylesheet"[^>]*href="([^"]+\.css)"[^>]*>/gi)
          );
          const cssChunks: string[] = [];
          for (const m of cssMatches) {
            const absCssPath = path.join(distDir, m[1].replace(/^\.\//, ''));
            if (fs.existsSync(absCssPath)) {
              cssChunks.push(fs.readFileSync(absCssPath, 'utf8'));
            }
          }
          const standaloneCssOut = path.join(distAssetsDir, 'dormex-standalone.css');
          fs.writeFileSync(standaloneCssOut, cssChunks.join('\n'), 'utf8');

          // Mirror standalone bundle to /standalone/ for direct root .html execution
          const rootStandaloneDir = path.resolve(__dirname, 'standalone');
          fs.mkdirSync(rootStandaloneDir, {recursive: true});
          fs.copyFileSync(standaloneJsOut, path.join(rootStandaloneDir, 'dormex-standalone.js'));
          fs.copyFileSync(standaloneCssOut, path.join(rootStandaloneDir, 'dormex-standalone.css'));

          // Generate all multi-page .html files in both dist/ and root /
          for (const page of ALL_HTML_PAGES) {
            fs.writeFileSync(
              path.join(distDir, page.filename),
              renderHtmlPage(page, './assets/dormex-standalone.css', './assets/dormex-standalone.js'),
              'utf8'
            );
            fs.writeFileSync(
              path.resolve(__dirname, page.filename),
              renderHtmlPage(
                page,
                './standalone/dormex-standalone.css',
                './standalone/dormex-standalone.js'
              ),
              'utf8'
            );
          }

          fs.rmSync(builtEntryHtmlPath, {force: true});
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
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
