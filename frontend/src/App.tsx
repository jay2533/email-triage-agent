/**
 * App.tsx — Top-level component, mounted by src/main.tsx.
 *
 * Sole responsibility: declare the client-side routes. All page-level UI
 * lives under src/pages/, and any shared layout/chrome (header, sidebar)
 * will be added later as wrapper components.
 *
 * Routes:
 *   - "/"        → UploadPage (CSV ingestion landing page)
 *   - "/inbox"   → InboxPage  (triaged email list + detail view)
 *
 * Uses react-router-dom v7's BrowserRouter — the default HTML5 history
 * backend, which gives us clean URLs (no '#') at the cost of needing the
 * server to fall back to index.html for unknown paths (Vite dev server
 * does this automatically; production deploy will need the same).
 */

import { BrowserRouter, Route, Routes } from "react-router-dom";
import UploadPage from "./pages/UploadPage";
import InboxPage from "./pages/InboxPage";

/**
 * Render the routed application shell.
 *
 * Doesn't take props and owns no state — routing components handle their
 * own data fetching. Keeping App.tsx this thin makes it trivial to add a
 * layout wrapper (header/footer) later without rewriting routes.
 *
 * @returns The full router tree.
 */
export default function App() {
  return (
    <BrowserRouter>
      {/* --- Route table --- */}
      {/* Each <Route element={...} /> mounts a page component when its
          path matches. Add a 404 catch-all (`<Route path="*" />`) once
          we have a NotFoundPage to render. */}
      <Routes>
        <Route path="/" element={<UploadPage />} />
        <Route path="/inbox" element={<InboxPage />} />
      </Routes>
    </BrowserRouter>
  );
}
