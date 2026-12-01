/**
 * The one HTTP client for the FastAPI backend.
 *
 * Every request uses a **relative** URL (empty base). Do not reintroduce an
 * `import.meta.env.VITE_API_URL` base: the Electron build serves the SPA from
 * `http://127.0.0.1:8000`, so an absolute `http://localhost:8000` base is a
 * different origin and CORS blocks it.
 */

/* ── FastAPI error shapes ── */

interface ValidationItem {
  loc?: unknown[];
  msg?: string;
  type?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** `["body", "grid_size"]` → `"grid_size"`; drops the location prefix. */
function locPath(loc: unknown): string {
  if (!Array.isArray(loc)) return "";
  const parts = loc
    .filter((p) => p !== "body" && p !== "query" && p !== "path" && p !== "header")
    .map((p) => String(p));
  return parts.join(".");
}

/** `"Input should be less than or equal to 1200"` → `"input should be…"`. */
function lowerFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/**
 * Human-readable message out of a parsed FastAPI error body.
 *
 * Handles both `{"detail": "..."}` and the 422 shape
 * `{"detail": [{loc, msg, type}, ...]}`, which is summarised as
 * `"grid_size: input should be less than or equal to 1200"`.
 * Returns `null` when the body is not a recognised FastAPI error.
 */
function detailFromBody(body: unknown): string | null {
  if (typeof body === "string") return body.trim() ? body.trim() : null;
  if (!isRecord(body)) return null;

  const detail = body.detail;
  if (typeof detail === "string") return detail.trim() ? detail.trim() : null;

  if (Array.isArray(detail)) {
    const parts = (detail as ValidationItem[])
      .map((item) => {
        if (!isRecord(item)) return String(item);
        const where = locPath(item.loc);
        const msg = lowerFirst(String(item.msg ?? "is invalid").trim());
        return where ? `${where}: ${msg}` : msg;
      })
      .filter(Boolean);
    if (parts.length) return parts.join("; ");
  }

  // Some routes answer `{"status": "error", "message": "..."}` with a 4xx/5xx.
  const message = body.message;
  if (typeof message === "string" && message.trim()) return message.trim();

  return null;
}

/* ── ApiError ── */

/**
 * A failed backend request.
 *
 * `message` is already the human-readable text the backend sent — the parsed
 * FastAPI `detail` (or a summary of its 422 validation array), falling back to
 * `"<status> <statusText>"`. **Components should render `error.message`
 * directly**; never print the raw response body, which is how researchers ended
 * up reading `API error 400: {"detail":"..."}` on screen.
 *
 * `detail` is the same text, `body` the parsed (or raw) response body, and
 * `status` / `url` / `method` are there for logging and diagnostics.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly body: unknown;
  readonly url: string;
  readonly method: string;

  constructor(init: {
    status: number;
    statusText?: string;
    detail: string;
    body: unknown;
    url: string;
    method: string;
  }) {
    super(init.detail);
    this.name = "ApiError";
    this.status = init.status;
    this.detail = init.detail;
    this.body = init.body;
    this.url = init.url;
    this.method = init.method;
    // Keeps `instanceof` working when TS targets ES5-era class emit.
    Object.setPrototypeOf(this, ApiError.prototype);
  }
}

/** Type guard: did this failure come from the backend with a status code? */
export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

/* ── request ── */

function methodOf(init?: RequestInit): string {
  return (init?.method ?? "GET").toUpperCase();
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Fetch `path` (always relative) and parse the JSON response.
 *
 * - Sets `Content-Type: application/json` only when there is a request body.
 * - Returns `undefined` for `204 No Content` (and for an empty 200 body).
 * - Throws {@link ApiError} for any non-2xx response.
 */
export async function request<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const method = methodOf(init);
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && init?.body !== null && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch (e) {
    // Network-level failure (backend down, offline). Still an ApiError so that
    // callers have one error type to render.
    throw new ApiError({
      status: 0,
      detail: e instanceof Error && e.message ? e.message : "Network request failed",
      body: null,
      url: path,
      method,
    });
  }

  if (res.status === 204) return undefined as T;

  if (!res.ok) {
    const body = await readBody(res);
    const detail =
      detailFromBody(body) ?? `${res.status} ${res.statusText || "Request failed"}`.trim();
    throw new ApiError({
      status: res.status,
      statusText: res.statusText,
      detail,
      body,
      url: path,
      method,
    });
  }

  const body = await readBody(res);
  return (body ?? undefined) as T;
}

/* ── Verb helpers ── */

function withBody(method: string, body: unknown, init?: RequestInit): RequestInit {
  return {
    ...init,
    method,
    body: body === undefined ? init?.body : JSON.stringify(body),
  };
}

export function get<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  return request<T>(path, { ...init, method: "GET" });
}

export function post<T = unknown>(path: string, body?: unknown, init?: RequestInit): Promise<T> {
  return request<T>(path, withBody("POST", body, init));
}

export function put<T = unknown>(path: string, body?: unknown, init?: RequestInit): Promise<T> {
  return request<T>(path, withBody("PUT", body, init));
}

export function patch<T = unknown>(path: string, body?: unknown, init?: RequestInit): Promise<T> {
  return request<T>(path, withBody("PATCH", body, init));
}

/** `delete` is a reserved word, so the helper is `del`. */
export function del<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  return request<T>(path, { ...init, method: "DELETE" });
}
