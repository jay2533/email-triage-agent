/**
 * main.tsx — Vite + React entry point.
 *
 * Bootstraps the application by:
 *   1. Importing the global stylesheet (which itself pulls in Tailwind v4
 *      via @import "tailwindcss").
 *   2. Creating a React 19 root attached to the #root element in index.html.
 *   3. Rendering <App /> inside <StrictMode> for development-time double-
 *      invocation checks.
 *
 * Nothing else lives here on purpose — routing, layout, and data fetching
 * all start inside <App /> so this file stays a one-glance bootstrap.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

// --- Locate the root DOM node ---
// index.html guarantees a #root element exists; the non-null assertion is
// safe under that invariant. If we ever rename the mount node, update both
// places at once.
const rootElement = document.getElementById("root")!;

// --- Render the app ---
// StrictMode is intentional in development — it surfaces side-effect bugs
// by running effects twice. It's a no-op in production builds.
createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
