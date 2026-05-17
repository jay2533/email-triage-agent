/**
 * vite.config.ts — Vite configuration for the email-triage-agent frontend.
 *
 * Two plugins are registered:
 *   - @vitejs/plugin-react   : React Fast Refresh + JSX transform.
 *   - @tailwindcss/vite      : Tailwind v4's first-party Vite plugin, which
 *                              replaces the v3-era PostCSS plugin and scans
 *                              source files for class usage on the fly.
 *
 * We deliberately keep this config minimal: no path aliases, no custom build
 * targets, no proxy. The backend lives on a different origin during dev
 * (http://localhost:3001) and is reached via the axios client in src/api,
 * which handles CORS without needing a Vite dev-server proxy.
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
export default defineConfig({
  // Plugin order matters only when plugins transform each other's output;
  // these two are independent, so we list them in "human reading order".
  plugins: [react(), tailwindcss()],
});
