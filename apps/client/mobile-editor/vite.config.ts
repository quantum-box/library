// Builds the iOS app's editor page into apps/ios/Library/Editor. One classic
// script and one stylesheet: a web view loading from disk cannot fetch modules.
import { copyFileSync } from 'node:fs'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const here = import.meta.dirname
const outDir = resolve(here, '../../ios/Library/Editor')

export default defineConfig({
  root: resolve(here, '..'),
  publicDir: false,
  plugins: [
    react(),
    tailwindcss(),
    { name: 'editor-html', closeBundle: () => copyFileSync(resolve(here, 'editor.html'), resolve(outDir, 'editor.html')) },
  ],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir,
    emptyOutDir: true,
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 20_000,
    rolldownOptions: {
      input: resolve(here, 'main.tsx'),
      output: {
        format: 'iife',
        codeSplitting: false,
        entryFileNames: 'editor.js',
        assetFileNames: 'editor[extname]',
      },
    },
  },
})
