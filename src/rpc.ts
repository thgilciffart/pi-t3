// Minimal client for T3 Code's WebSocket RPC (Effect RPC, JSON serialization).
// One connection per call keeps the lifecycle simple; /t3 makes only two calls.

export class RpcError extends Error {}

export interface RpcOptions {
  /** Server origin from server-runtime.json, such as http://127.0.0.1:3773. */
  origin: string;
  token: string;
  timeoutMs?: number;
  /** Injected for tests. Defaults to the global WebSocket (Node 22+). */
  WebSocketImpl?: typeof WebSocket;
}

export function socketUrl(origin: string): string {
  const url = new URL("/ws", origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  // The server rejects clients that do not speak orchestration protocol 2.
  url.searchParams.set("orchestrationProtocol", "2");
  return url.href;
}

function failureMessage(exit: any): string {
  const cause = exit?.cause;
  const found: string[] = [];
  const visit = (node: any) => {
    if (!node || typeof node !== "object" || found.length) return;
    const error = node.error ?? node.defect;
    if (error) {
      found.push(typeof error === "string" ? error : error.message ?? error.detail ?? error._tag ?? JSON.stringify(error));
      return;
    }
    for (const value of Object.values(node)) visit(value);
  };
  visit(cause);
  return found[0] ?? JSON.stringify(cause ?? exit);
}

export function callRpc<T>(method: string, payload: unknown, options: RpcOptions): Promise<T> {
  const Impl = options.WebSocketImpl ?? globalThis.WebSocket;
  if (!Impl) return Promise.reject(new RpcError("This Node.js version has no WebSocket client. Use Node.js 22.19 or later."));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    // Node's WebSocket (undici) accepts headers in its init object.
    const ws = new (Impl as any)(socketUrl(options.origin), { headers: { Authorization: `Bearer ${options.token}` } }) as WebSocket;
    const finish = (error: Error | undefined, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* already closed */ }
      if (error) reject(error); else resolve(value as T);
    };
    const timer = setTimeout(() => finish(new RpcError(`T3 Code did not answer ${method} in time.`)), options.timeoutMs ?? 120_000);
    ws.onopen = () => {
      ws.send(JSON.stringify({ _tag: "Request", id: "1", tag: method, payload, headers: [] }));
    };
    ws.onmessage = (event: MessageEvent) => {
      let messages: any;
      try { messages = JSON.parse(String(event.data)); } catch { return; }
      for (const message of Array.isArray(messages) ? messages : [messages]) {
        if (message?._tag === "Ping") { ws.send(JSON.stringify({ _tag: "Pong" })); continue; }
        if (message?._tag === "Defect") { finish(new RpcError(`T3 Code reported an error: ${failureMessage({ cause: { defect: message.defect } })}`)); return; }
        if (message?._tag !== "Exit" || message.requestId !== "1") continue;
        const exit = message.exit;
        if (exit?._tag === "Success") finish(undefined, exit.value as T);
        else finish(new RpcError(`T3 Code could not run ${method}: ${failureMessage(exit)}`));
        return;
      }
    };
    ws.onerror = () => finish(new RpcError(`Could not connect to T3 Code at ${options.origin}.`));
    ws.onclose = (event: CloseEvent) => finish(new RpcError(`T3 Code closed the connection (${event.code}${event.reason ? `: ${event.reason}` : ""}).`));
  });
}
