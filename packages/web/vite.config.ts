import { defineConfig } from "vite"

// The API runs separately: the stub on 8280 (`pnpm stub`) or the real server
// on 8200 (`API_URL=http://localhost:8200 pnpm dev`).
const target = process.env.API_URL ?? "http://localhost:8280"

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
