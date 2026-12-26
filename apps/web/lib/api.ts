export interface FieldError {
  path: string;
  message: string;
}

/** An RFC 9457 problem returned by the API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    readonly title: string,
    readonly detail?: string,
    readonly errors: FieldError[] = [],
    /** The whole problem body, for extension members such as existingStudentId. */
    readonly body: Record<string, unknown> = {},
  ) {
    super(detail ? `${title}: ${detail}` : title);
  }

  get slug(): string {
    return this.type.split('/').pop() ?? '';
  }
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

function csrfToken(): string {
  const m = /(?:^|;\s*)ucmaqs_csrf=([^;]+)/.exec(document.cookie);
  return m ? decodeURIComponent(m[1]) : '';
}

export interface RequestOptions {
  body?: unknown;
  ifMatch?: number;
  reason?: string;
  signal?: AbortSignal;
}

export async function api<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T & { _etag?: number }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-CSRF-Token'] = csrfToken();
  if (opts.ifMatch !== undefined) headers['If-Match'] = `"${opts.ifMatch}"`;
  if (opts.reason) headers['X-Reason'] = encodeURIComponent(opts.reason);

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'network', 'Cannot reach the server', 'Check your connection and try again');
  }

  if (res.status === 204) return {} as T & { _etag?: number };
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new ApiError(res.status, json.type ?? 'unknown', json.title ?? res.statusText, json.detail, json.errors ?? [], json);
  }
  const etag = res.headers.get('ETag');
  if (etag && json && typeof json === 'object') json._etag = Number(etag.replaceAll('"', '').replace('W/', ''));
  return json;
}

export const get = <T>(path: string, signal?: AbortSignal) => api<T>('GET', path, { signal });
export const post = <T>(path: string, body?: unknown) => api<T>('POST', path, { body: body ?? {} });

export function query(params: Record<string, string | number | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Uploads one file as the request body (the server checks its type from the bytes). */
export async function upload<T>(path: string, file: File, ifMatch?: number, extra: Record<string, string> = {}): Promise<T> {
  let res: Response;
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': csrfToken(), 'X-File-Name': encodeURIComponent(file.name) };
  if (ifMatch !== undefined) headers['If-Match'] = `"${ifMatch}"`;
  Object.assign(headers, extra);
  try {
    res = await fetch(`/api/v1${path}`, {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      body: file,
    });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the server', 'Check your connection and try again');
  }
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, json.type ?? 'unknown', json.title ?? res.statusText, json.detail, json.errors ?? [], json);
  return json as T;
}
