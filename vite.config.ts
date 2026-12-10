import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const target = `http://localhost:${process.env.PORT ?? 7311}`

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': target,
      '/mcp': target,
      '/ws': { target, ws: true },
    },
  },
})
