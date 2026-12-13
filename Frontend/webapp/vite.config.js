/* global process */
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The dev server and `vite preview` both forward /api to the FastAPI backend.
// Override the target with VITE_API_PROXY_TARGET (scripts/demo_up.sh does this).
const apiTarget = process.env.VITE_API_PROXY_TARGET || 'http://localhost:8000'

const proxy = {
  '/api': {
    target: apiTarget,
    changeOrigin: true,
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: { proxy },
  // `vite preview` serves the production build; allow tunnel hostnames (demo_tunnel.sh).
  preview: { proxy, allowedHosts: true },
})
