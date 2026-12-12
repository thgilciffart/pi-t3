import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "bun:test";
import { candidateFor, desktopLink, importedThread, piSessionsDir, scratchFolder, T3Cli, type Exec } from "../src/t3.ts";

test("desktopLink converts hosted thread links to the t3code scheme", () => {
  assert.equal(desktopLink("https://app.t3.codes/threads/env-1/import:pi:abc"), "t3code://threads/env-1/import:pi:abc");
  assert.equal(desktopLink("https://app.t3.codes/new"), undefined);
  assert.equal(desktopLink("not a url"), undefined);
});

test("piSessionsDir follows Pi's environment overrides", () => {
  assert.equal(piSessionsDir({}), join(homedir(), ".pi", "agent", "sessions"));
  assert.equal(piSessionsDir({ PI_CODING_AGENT_DIR: "/x/agent" }), "/x/agent/sessions");
  assert.equal(piSessionsDir({ PI_CODING_AGENT_DIR: "/x/agent", PI_CODING_AGENT_SESSION_DIR: "/y" }), "/y");
});

test("scratchFolder matches the folders T3 Code refuses to import from", () => {
  const env = { T3CODE_HOME: "/h/.t3" };
  assert.equal(scratchFolder("/h", env, "/h"), "your home folder");
  assert.equal(scratchFolder("/h/", env, "/h"), "your home folder");
  assert.equal(scratchFolder("/tmp", env, "/h"), "a temp folder");
  assert.equal(scratchFolder("/h/Downloads/x", env, "/h"), "Downloads");
  assert.equal(scratchFolder("/h/.t3/worktrees/a", env, "/h"), "T3 Code's own folder");
  assert.equal(scratchFolder("/h/code", env, "/h"), undefined);
  assert.equal(scratchFolder("/tmp/repo", env, "/h"), undefined);
});

test("candidateFor picks the deepest candidate containing cwd, with or without a project", () => {
  const candidates = [
    { path: "/home/u", projectId: "home", sources: ["pi"] },
    { path: "/home/u/repo", sources: ["pi"] },
    { path: "/home/u/repo/pkg", projectId: "pkg", sources: ["pi"] },
    { path: "/home/u/repository", projectId: "lookalike", sources: ["pi"] },
  ];
  assert.equal(candidateFor("/home/u/repo/pkg/src", candidates)?.projectId, "pkg");
  // A nested repository is its own candidate even when a parent folder is a project.
  assert.deepEqual(candidateFor("/home/u/repo/src", candidates), { path: "/home/u/repo", sources: ["pi"] });
  assert.equal(candidateFor("/home/u/notes", candidates)?.projectId, "home");
  assert.equal(candidateFor("/elsewhere", candidates), undefined);
});

test("importedThread matches T3's import thread id for the session", () => {
  const threads = [
    { threadId: "abc", projectId: "p", title: "native" },
    { threadId: "import:pi:other", projectId: "p", title: "other" },
    { threadId: "import:pi:01a2", projectId: "p", title: "mine" },
  ];
  assert.equal(importedThread(threads, "01a2")?.title, "mine");
  assert.equal(importedThread(threads, "abc"), undefined);
});

test("listThreads reports a missing project as undefined and other failures as errors", async () => {
  const replies = [
    { stdout: "", stderr: "No T3 Code project matches '/tmp/x'. Pass a project id or a path inside a project.", code: 1 },
    { stdout: "", stderr: "No running T3 Code server uses /home/u/.t3. Start T3 Code, then retry.", code: 1 },
    { stdout: '[{"threadId":"t","projectId":"p","title":"x"}]', stderr: "", code: 0 },
  ];
  const cli = new T3Cli(async () => replies.shift()!, "t3");
  assert.equal(await cli.listThreads("/tmp/x"), undefined);
  await assert.rejects(cli.listThreads("/tmp/x"), /No running T3 Code server/);
  assert.deepEqual(await cli.listThreads("/tmp/x"), [{ threadId: "t", projectId: "p", title: "x" }]);
});

test("withToken requests narrow scopes and revokes the token even when the call fails", async () => {
  const calls: string[][] = [];
  const exec: Exec = async (_command, args) => {
    calls.push(args);
    if (args[2] === "issue") return { stdout: JSON.stringify({ sessionId: "s1", token: "tok" }), stderr: "", code: 0 };
    return { stdout: "", stderr: "", code: 0 };
  };
  const cli = new T3Cli(exec, "t3");
  await assert.rejects(cli.withToken(async (token) => { assert.equal(token, "tok"); throw new Error("boom"); }), /boom/);
  const issue = calls[0];
  assert.ok(issue.includes("--ttl") && issue.includes("5m"));
  assert.deepEqual(issue.filter((_, i) => issue[i - 1] === "--scope"), ["orchestration:read", "orchestration:operate", "filesystem:read", "filesystem:write"]);
  assert.deepEqual(calls[1], ["auth", "session", "revoke", "s1"]);
});

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

test("serverOrigin reads T3 Code's runtime file", async () => {
  const home = await mkdtemp(join(tmpdir(), "pi-t3-home-"));
  temporary.push(home);
  const cli = new T3Cli(async () => ({ stdout: "", stderr: "", code: 0 }), "t3", { T3CODE_HOME: home });
  await assert.rejects(cli.serverOrigin(), /not running/);
  await mkdir(join(home, "userdata"));
  await writeFile(join(home, "userdata", "server-runtime.json"), JSON.stringify({ origin: "http://127.0.0.1:4000" }));
  assert.equal(await cli.serverOrigin(), "http://127.0.0.1:4000");
});

test("unsettle dispatches T3 Code's thread.unsettle command", async () => {
  const calls: unknown[][] = [];
  const rpc = (async (...args: unknown[]) => { calls.push(args); return { sequence: 1 }; }) as any;
  await new T3Cli((async () => ({ stdout: "", stderr: "", code: 0 })) as Exec, "t3", {}, rpc).unsettle("import:pi:abc", { origin: "http://x", token: "tok" });
  const [method, payload, options] = calls[0] as [string, any, any];
  assert.equal(method, "orchestration.dispatchCommand");
  assert.equal(payload.type, "thread.unsettle");
  assert.equal(payload.threadId, "import:pi:abc");
  assert.equal(payload.reason, "user");
  assert.match(payload.commandId, /^[0-9a-f-]{36}$/);
  assert.equal(options.token, "tok");
});
