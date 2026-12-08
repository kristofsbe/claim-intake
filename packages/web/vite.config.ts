import { defineConfig } from "vite"

// The API runs separately (`pnpm dev` at the repo root, port 8200); set
// API_URL to proxy elsewhere.
const target = process.env.API_URL ?? "http://localhost:8200"

export default defineConfig({
  server: {
    port: 3200,
    strictPort: true,
    proxy: {
      "/v1": { target, changeOrigin: true },
      "/health": { target, changeOrigin: true }
    }
  },
  preview: { port: 3200, strictPort: true }
})
