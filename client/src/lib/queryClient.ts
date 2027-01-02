import { QueryClient, QueryFunction } from "@tanstack/react-query";
import { API_BASE_URL } from "@/lib/api-base";

// Event emitter for auth errors (session expiry)
type AuthErrorHandler = (code?: string) => void;
const authErrorHandlers: AuthErrorHandler[] = [];

export function onAuthError(handler: AuthErrorHandler) {
  authErrorHandlers.push(handler);
  return () => {
    const index = authErrorHandlers.indexOf(handler);
    if (index > -1) authErrorHandlers.splice(index, 1);
  };
}

function emitAuthError(code?: string) {
  authErrorHandlers.forEach(handler => handler(code));
}

async function throwIfResNotOk(res: Response, path?: string) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    const contentType = res.headers.get("content-type") || "";
    let parsed: { code?: string; message?: string } | undefined;
    if (contentType.includes("application/json")) {
      try { parsed = JSON.parse(text); } catch { /* Use the original response below. */ }
    }
    if (res.status === 401) {
      // PIN rejection is not a session failure, including on older servers.
      const wrongPin = path === "/api/steepin/action" &&
        (parsed?.code === "INVALID_PIN" || parsed?.message === "Invalid passcode");
      if (!wrongPin) emitAuthError(parsed?.code);
    }
    if (parsed?.message) throw new Error(`${res.status}: ${parsed.message}`);

    if (/^\s*<!doctype html/i.test(text) || /^\s*<html/i.test(text)) {
      throw new Error(`${res.status}: Server route not found for ${res.url}. Please check the API URL/deployment.`);
    }

    throw new Error(`${res.status}: ${text}`);
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  signal?: AbortSignal,
): Promise<Response> {
  const res = await fetch(`${API_BASE_URL}${url}`, {
    method,
    signal,
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res, url);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await fetch(`${API_BASE_URL}${queryKey.join("/")}`, {
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      const error = await res.json().catch(() => null);
      emitAuthError(error?.code);
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000, // 5 minutes - longer to use bootstrap data effectively
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
