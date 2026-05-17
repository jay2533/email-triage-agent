/**
 * api/client.ts — Shared axios instance + cross-cutting HTTP helpers.
 *
 * Why a single shared instance:
 *   - Base URL is configured once. Every call site uses paths like
 *     `apiClient.get("/emails")` and gets pointed at the right server.
 *   - Default headers (Content-Type) live in one place, so adding things
 *     like an Authorization header later is a one-line change.
 *   - It's an axios *instance* (not the global axios), so two front-ends in
 *     the same page wouldn't trample each other's defaults.
 *
 * In addition to the client, this module also exports {@link extractErrorMessage}
 * — a small helper that turns the messy "thrown unknown" we get from axios
 * into a single human-readable string. Both UI pages call it from their
 * catch blocks, so it belongs next to the client they call.
 *
 * The dev backend runs on http://localhost:3001 with all routes mounted
 * under /api (see backend/src/index.ts). When we deploy, this constant
 * will likely come from an env var injected at build time.
 */

import axios, { AxiosError, type AxiosInstance } from "axios";

// --- Base URL ---
// Hardcoded for now because there's only one dev environment. Promote to
// import.meta.env.VITE_API_URL once we have a hosted backend.
const API_BASE_URL = "http://localhost:3001/api";

/**
 * Pre-configured axios instance used by every API call in the app.
 *
 * Notes for callers:
 *   - No default Content-Type is set on the instance. axios infers the right
 *     header per request automatically: `application/json` for plain object
 *     bodies, `multipart/form-data; boundary=…` for FormData bodies. Setting
 *     an instance-level default would *override* the FormData auto-detection
 *     and break the CSV upload route, because axios would send the JSON
 *     header without the multipart boundary the server needs to parse the file.
 *   - Errors from this client throw with `error.response.data` populated
 *     when the backend returns the `{ error, details? }` shape, so UI
 *     components can show backend-supplied details where useful.
 */
export const apiClient: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  // Intentionally no `headers` config — see the note above. If you need to
  // add a header that applies to every request (e.g. an Authorization
  // bearer token), prefer a request interceptor over a default Content-Type.
});

// =============================================================================
// Error helpers
// =============================================================================

/**
 * Shape of every backend route's error body — matches `{ error, details? }`
 * returned by every Express route handler in this project. Defined here
 * because the type is only useful in concert with {@link extractErrorMessage}.
 *
 * @property error    Short error label.
 * @property details  Optional longer explanation; preferred when present.
 */
interface BackendErrorBody {
  error: string;
  details?: string;
}

/**
 * Extract a user-friendly error message from an unknown thrown value.
 *
 * Priority order (most-to-least specific):
 *   1. Backend's `details` field (longest, route-supplied context).
 *   2. Backend's `error` label.
 *   3. axios's own `error.message` (network / setup errors, e.g. "Network Error").
 *   4. A generic fallback string.
 *
 * Lives next to {@link apiClient} so any caller that talks to our backend has
 * a single place to import from for both the request and its error handling.
 *
 * @param err Whatever was caught in a try/catch (typed `unknown` because
 *             JavaScript can throw any value).
 * @returns Single-line message safe to render in an alert or banner.
 */
export function extractErrorMessage(err: unknown): string {
  if (err instanceof AxiosError) {
    // axios stuffs the JSON body the server returned into response.data.
    // We narrow to BackendErrorBody only when the relevant field is a string.
    const responseBody = err.response?.data as Partial<BackendErrorBody> | undefined;
    if (responseBody?.details && typeof responseBody.details === "string") {
      return responseBody.details;
    }
    if (responseBody?.error && typeof responseBody.error === "string") {
      return responseBody.error;
    }
    if (err.message) return err.message;
  }
  if (err instanceof Error) return err.message;
  return "An unexpected error occurred.";
}

/**
 * Extract the short error label from an unknown thrown value.
 *
 * Returns the backend's `error` field when present — that's the route-supplied
 * title (e.g. "Missing required columns") that pairs with the longer `details`
 * message. Used by the UI to render a specific banner heading rather than a
 * generic "Something went wrong" when the server told us exactly what's wrong.
 *
 * @param err Whatever was caught in a try/catch.
 * @returns The backend error label, or null when no structured title is available.
 */
export function extractErrorTitle(err: unknown): string | null {
  if (err instanceof AxiosError) {
    const responseBody = err.response?.data as Partial<BackendErrorBody> | undefined;
    if (responseBody?.error && typeof responseBody.error === "string") {
      return responseBody.error;
    }
  }
  return null;
}

export default apiClient;
