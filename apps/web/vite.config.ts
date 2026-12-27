import react from '@vitejs/plugin-react'
import path from 'path'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'library-landing-dev',
      configureServer(server) {
        server.middlewares.use((request, _response, next) => {
          const path = request.url?.split('?')[0]
          if (path === '/' || path === '/en/' || path === '/en') request.url = '/landing.html'
          next()
        })
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      input: {
        landing: path.resolve(__dirname, 'landing.html'),
      },
    },
  },
  server: {
    port: 5010,
  },
})
