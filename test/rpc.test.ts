import assert from "node:assert/strict";
import { test } from "bun:test";
import { callRpc, socketUrl } from "../src/rpc.ts";

type Reply = (socket: FakeSocket, request: any) => void;

class FakeSocket {
  static reply: Reply;
  static last: FakeSocket;
  sent: any[] = [];
  closed = false;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  onclose?: (event: { code: number; reason: string }) => void;
  constructor(public url: string, public init: any) {
    FakeSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(data: string) {
    const message = JSON.parse(data);
    this.sent.push(message);
    if (message._tag === "Request") FakeSocket.reply(this, message);
  }
  emit(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  close() { this.closed = true; }
}

const options = { origin: "http://127.0.0.1:3773", token: "secret", WebSocketImpl: FakeSocket as unknown as typeof WebSocket };

test("socketUrl targets /ws with orchestration protocol 2", () => {
  assert.equal(socketUrl("http://127.0.0.1:3773"), "ws://127.0.0.1:3773/ws?orchestrationProtocol=2");
  assert.equal(socketUrl("https://host.example"), "wss://host.example/ws?orchestrationProtocol=2");
});

test("callRpc sends an Effect RPC request with a bearer token and resolves the success value", async () => {
  FakeSocket.reply = (socket, request) => {
    socket.emit({ _tag: "Ping" });
    socket.emit({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value: { importedCount: 2 } } });
  };
  const value = await callRpc("agentSessions.import", { projectId: "p" }, options);
  assert.deepEqual(value, { importedCount: 2 });
  const socket = FakeSocket.last;
  assert.equal(socket.init.headers.Authorization, "Bearer secret");
  assert.deepEqual(socket.sent[0], { _tag: "Request", id: "1", tag: "agentSessions.import", payload: { projectId: "p" }, headers: [] });
  assert.deepEqual(socket.sent[1], { _tag: "Pong" });
  assert.ok(socket.closed);
});

test("callRpc rejects with the server's failure message", async () => {
  FakeSocket.reply = (socket, request) => socket.emit({
    _tag: "Exit", requestId: request.id,
    exit: { _tag: "Failure", cause: { _tag: "Fail", error: { _tag: "AgentSessionImportProjectNotFoundError", message: "Project not found" } } },
  });
  await assert.rejects(callRpc("agentSessions.import", {}, options), /Project not found/);
});

test("callRpc rejects when the connection closes before an answer", async () => {
  FakeSocket.reply = (socket) => socket.onclose?.({ code: 1006, reason: "" });
  await assert.rejects(callRpc("agentSessions.scan", {}, options), /closed the connection \(1006\)/);
});

test("callRpc times out", async () => {
  FakeSocket.reply = () => {};
  await assert.rejects(callRpc("agentSessions.scan", {}, { ...options, timeoutMs: 20 }), /did not answer/);
});
