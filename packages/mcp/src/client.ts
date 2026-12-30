import { createTRPCClient, createWSClient, wsLink, TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable, type ReadonlyBehaviorSubject, type Unsubscribable } from "@trpc/server/observable";
import type { inferRouterInputs } from "@trpc/server";
import { WebSocket } from "ws";
import type { AppRouter } from "backend";

// Backend host defaults to localhost, but in `dev:host` mode the backend binds
// to a specific LAN/Tailscale interface — set BACKEND_WS_HOST (or BIND_HOST) so
// the MCP server can still reach it. The one-port server serves the WebSocket
// under /trpc: BACKEND_WS_URL names it whole.
const backendHost = process.env.BACKEND_WS_HOST || process.env.BIND_HOST || 'localhost';
const backendWsUrl = process.env.BACKEND_WS_URL || `ws://${backendHost}:${process.env.PORT_BACKEND_WS || '3001'}`;

// The WebSocket transport queues requests through repeated reconnects. Wait
// before handing it an operation so an offline timeout cannot leave a queued edit.
// "pending" is tRPC's connected state. Never time out a running operation here.
export function waitForConnection(
  connection: ReadonlyBehaviorSubject<{ state: string }>,
  timeoutMs: number,
): TRPCLink<AppRouter> {
  return () => ({ op, next }) => {
    if (connection.get().state === "pending") return next(op);
    return observable(observer => {
      const cancel = () => observer.error(new TRPCClientError("Cancelled while waiting for the Aimparency backend."));
      if (op.signal?.aborted) return cancel();
      op.signal?.addEventListener("abort", cancel, { once: true });
      let request: Unsubscribable | undefined;
      const timer = setTimeout(() => {
        observer.error(new TRPCClientError("Aimparency backend unavailable. Check the connection and retry."));
      }, timeoutMs);
      const waiting = connection.subscribe({
        next({ state }) {
          if (state !== "pending" || request) return;
          op.signal?.removeEventListener("abort", cancel);
          clearTimeout(timer);
          // The subject iterates its subscribers in place. Removing one during
          // notification would skip the next waiting request.
          queueMicrotask(() => waiting.unsubscribe());
          request = next(op).subscribe(observer);
        },
      });
      return () => {
        op.signal?.removeEventListener("abort", cancel);
        clearTimeout(timer);
        waiting.unsubscribe();
        request?.unsubscribe();
      };
    });
  };
}

// A token acts as that account on a server with accounts; without one the
// backend grants what it grants anyone (everything without login, reading with accounts).
export function createBackendClient(token?: string, connectTimeoutMs?: number, url = backendWsUrl) {
  const wsClient = createWSClient({
    url,
    WebSocket: WebSocket as never,
    connectionParams: token ? { token } : undefined,
  });
  const links: TRPCLink<AppRouter>[] = [];
  if (connectTimeoutMs) links.push(waitForConnection(wsClient.connectionState, connectTimeoutMs));
  links.push(wsLink({ client: wsClient }));
  const trpc = createTRPCClient<AppRouter>({ links });
  return { trpc, close: () => wsClient.close() };
}

export type BackendClient = ReturnType<typeof createBackendClient>["trpc"];
export type BackendInputs = inferRouterInputs<AppRouter>;
