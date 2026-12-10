import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // MuPDF (WebAssembly) uses top-level await and loads its .wasm next to the module
  build: { target: "es2022" },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["mupdf"] },
  server: {
    port: 5173,
    proxy: { "/api": { target: process.env.FOLDLY_API ?? "http://127.0.0.1:8000", changeOrigin: true } },
  },
});
