import { defineConfig, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** The same headers the hosted site sends (backend/export_static.py): the office converter needs an isolated page. */
const isolation = {
  name: "isolation-headers",
  configureServer(server: ViteDevServer) {
    server.middlewares.use((req, res, next) => {
      if (/^\/(word|excel|powerpoint)-to-pdf\b/.test(req.url ?? "")) res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      if (!/^\/(?!word-to-pdf|excel-to-pdf|powerpoint-to-pdf)[a-z0-9-]*(\?.*)?$/.test(req.url ?? "")) res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      next();
    });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), isolation],
  // MuPDF (WebAssembly) uses top-level await and loads its .wasm next to the module
  build: { target: "es2022" },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["mupdf"] },
  server: {
    port: 5173,
    proxy: { "/api": { target: process.env.FOLDLY_API ?? "http://127.0.0.1:8000", changeOrigin: true } },
  },
});
