import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "bun:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import t3Extension, { importCurrentSession } from "../src/index.ts";
import type { Exec, ScanCandidate, T3Cli, T3Thread } from "../src/t3.ts";

const SESSION = "01a25d25-c57b-71f1-bf3f-e7e775b518e6";
const thread: T3Thread = { threadId: `import:pi:${SESSION}`, projectId: "proj", title: "Fix the build", settled: true, link: `https://app.t3.codes/threads/env/import:pi:${SESSION}` };

const temporary: string[] = [];
const capabilities = getCapabilities();
afterEach(async () => { setCapabilities(capabilities); await Promise.all(temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

async function harness(options: { project?: boolean; alreadyImported?: boolean; importIt?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pi-t3-ext-"));
  temporary.push(dir);
  const sessionFile = join(dir, "session.jsonl");
  await writeFile(sessionFile, "{}\n");
  const notices: { message: string; type: string }[] = [];
  const selects: string[][] = [];
  const confirms: string[] = [];
  const widgets: (string | undefined)[] = [];
  const opened: string[] = [];
  const state = { project: options.project ?? true, imported: options.alreadyImported ?? false, shutdown: false, importArgs: [] as unknown[], unsettled: [] as string[], unsettleFails: false };
  const selection: (string | undefined)[] = [];
  const ctx = {
    cwd: "/repo/src",
    hasUI: true,
    isIdle: () => true,
    waitForIdle: async () => {},
    shutdown: () => { state.shutdown = true; },
    sessionManager: { getSessionFile: () => sessionFile, getSessionId: () => SESSION, getCwd: () => "/repo/src" },
    ui: {
      theme: { fg: (color: string, text: string) => `<${color}>${text}</${color}>`, getFgAnsi: (color: string) => `<${color}>` },
      setWidget: (key: string, lines?: string[]) => { assert.equal(key, "pi-t3-progress"); widgets.push(lines?.join("\n")); },
      notify: (message: string, type: string) => { notices.push({ message, type }); },
      confirm: async (title: string) => { confirms.push(title); assert.equal(widgets.at(-1), undefined); return true; },
      select: async (_title: string, options: string[]) => { selects.push(options); assert.equal(widgets.at(-1), undefined); return selection.shift(); },
    },
  } as unknown as ExtensionCommandContext;
  const cli = {
    listThreads: async (project: string) => { assert.equal(project, "proj"); return state.imported ? [thread] : []; },
    addProject: async (path: string) => { assert.equal(path, "/repo"); state.project = true; },
    serverOrigin: async () => "http://127.0.0.1:3773",
    withToken: async <T>(fn: (token: string) => Promise<T>) => fn("tok"),
    scan: async (): Promise<ScanCandidate[]> => [
      { path: "/", projectId: "home", sources: ["pi"] },
      { path: "/repo", ...(state.project ? { projectId: "proj" } : {}), sources: ["pi"] },
    ],
    unsettle: async (threadId: string) => {
      if (state.unsettleFails) throw new Error("boom");
      state.unsettled.push(threadId);
    },
    importSessions: async (...args: unknown[]) => {
      state.importArgs = args;
      const fresh = !state.imported && (options.importIt ?? true);
      if (fresh) state.imported = true;
      return { importedCount: fresh ? 3 : 0, skippedCount: 0 };
    },
  } as unknown as T3Cli;
  const exec: Exec = async (_command, args) => { opened.push(args.at(-1)!); return { stdout: "", stderr: "", code: 0 }; };
  return { ctx, cli, exec, notices, selects, confirms, widgets, opened, state, selection };
}

test("imports the session, reports other imports, and opens the desktop link", async () => {
  setCapabilities({ ...capabilities, hyperlinks: true });
  const h = await harness();
  h.selection.push("Open in T3 Code");
  await importCurrentSession(h.ctx, h.cli, h.exec);
  assert.deepEqual(h.state.importArgs.slice(0, 2), ["proj", "/repo"]);
  assert.deepEqual(h.selects[0], ["Open in T3 Code and quit Pi", "Open in T3 Code", "Done"]);
  assert.deepEqual(h.opened, [`t3code://threads/env/import:pi:${SESSION}`]);
  const summary = h.notices.at(-1)!;
  const [headline, othersLine] = summary.message.split("\n");
  assert.ok(headline.startsWith(`Imported "Fix the build" into T3 Code. \x1b[22m\x1b]8;;t3code://threads/env/import:pi:${SESSION}\x1b\\`));
  assert.ok(headline.includes("<accent>Open in T3 Code</accent>\x1b]8;;\x1b\\<dim>"));
  assert.match(othersLine, /^T3 Code also imported 2 other recent session/);
  assert.doesNotMatch(summary.message, /https:/);
  assert.equal(h.state.shutdown, false);
  assert.deepEqual(h.state.unsettled, [thread.threadId]);
});

test("still imports when T3 Code will not unsettle the thread", async () => {
  const h = await harness();
  h.state.unsettleFails = true;
  await importCurrentSession(h.ctx, h.cli, h.exec, "--no-open");
  assert.ok(h.notices.some((n) => n.type === "warning" && /Settled list/.test(n.message)));
  assert.match(h.notices.at(-1)!.message, /Imported "Fix the build"/);
});

test("shows the desktop link as text where hyperlinks do not work", async () => {
  setCapabilities({ ...capabilities, hyperlinks: false });
  const h = await harness();
  await importCurrentSession(h.ctx, h.cli, h.exec, "--no-open");
  assert.equal(h.notices.at(-1)!.message, `Imported "Fix the build" into T3 Code. Open in T3 Code: t3code://threads/env/import:pi:${SESSION}\nT3 Code also imported 2 other recent session(s) from this project.`);
  setCapabilities({ ...capabilities, hyperlinks: true });
  (h.ctx as any).hasUI = false;
  await importCurrentSession(h.ctx, h.cli, h.exec, "--no-open");
  assert.doesNotMatch(h.notices.at(-1)!.message, /\x1b/);
});

test("shows an animated progress line while importing and removes it", async () => {
  const h = await harness({ project: false });
  await importCurrentSession(h.ctx, h.cli, h.exec, "--no-open");
  assert.deepEqual(h.widgets, ["<dim>Importing into T3 Code.</dim>", undefined, "<dim>Importing into T3 Code.</dim>", undefined]);
  assert.ok(!h.notices.some((n) => /Importing/.test(n.message)));

  const failing = await harness();
  (failing.cli as any).importSessions = async () => { throw new Error("T3 went away"); };
  await assert.rejects(importCurrentSession(failing.ctx, failing.cli, failing.exec), /T3 went away/);
  assert.equal(failing.widgets.at(-1), undefined);
});

test("cycles the dots while T3 Code works", async () => {
  const h = await harness();
  let finish!: () => void;
  (h.cli as any).scan = () => new Promise((resolve) => { finish = () => resolve([{ path: "/repo", projectId: "proj", sources: ["pi"] }]); });
  const run = importCurrentSession(h.ctx, h.cli, h.exec, "--no-open");
  await new Promise((resolve) => setTimeout(resolve, 1300));
  finish();
  await run;
  assert.deepEqual(h.widgets.slice(0, 4), [".", "..", "...", "."].map((dots) => `<dim>Importing into T3 Code${dots}</dim>`));
  assert.equal(h.widgets.at(-1), undefined);
});

test("open and quit shuts Pi down after opening", async () => {
  const h = await harness();
  h.selection.push("Open in T3 Code and quit Pi");
  await importCurrentSession(h.ctx, h.cli, h.exec);
  assert.equal(h.opened.length, 1);
  assert.equal(h.state.shutdown, true);
});

test("offers to add a project for the session's repository even when a parent folder is a project", async () => {
  const h = await harness({ project: false });
  await importCurrentSession(h.ctx, h.cli, h.exec, "--no-open");
  assert.deepEqual(h.confirms, ["Add a T3 Code project?"]);
  assert.equal(h.selects.length, 0);
  assert.equal(h.opened.length, 0);
});

test("says when the session was already imported", async () => {
  const h = await harness({ alreadyImported: true });
  await importCurrentSession(h.ctx, h.cli, h.exec, "--open");
  assert.match(h.notices.at(-1)!.message, /already in T3 Code/);
  assert.doesNotMatch(h.notices.at(-1)!.message, /other recent/);
  assert.equal(h.opened.length, 1);
});

test("explains when T3 Code skipped this session", async () => {
  const h = await harness({ importIt: false });
  await assert.rejects(importCurrentSession(h.ctx, h.cli, h.exec), /not this one/);
});

test("explains that T3 Code skips sessions started in the home folder", async () => {
  const h = await harness();
  (h.ctx.sessionManager as any).getCwd = () => homedir();
  (h.cli as any).scan = async () => [{ path: "/repo", projectId: "proj", sources: ["pi"] }];
  await assert.rejects(importCurrentSession(h.ctx, h.cli, h.exec), /does not import sessions started in your home folder/);
  (h.ctx.sessionManager as any).getCwd = () => "/elsewhere";
  await assert.rejects(importCurrentSession(h.ctx, h.cli, h.exec), /did not find this Pi session/);
});

test("refuses unsaved sessions and unknown options", async () => {
  const h = await harness();
  await assert.rejects(importCurrentSession(h.ctx, h.cli, h.exec, "--bogus"), /Unknown option --bogus/);
  (h.ctx.sessionManager as any).getSessionFile = () => undefined;
  await assert.rejects(importCurrentSession(h.ctx, h.cli, h.exec), /not saved to disk/);
  (h.ctx.sessionManager as any).getSessionFile = () => "/nonexistent/session.jsonl";
  await assert.rejects(importCurrentSession(h.ctx, h.cli, h.exec), /after the first reply/);
});

test("registers /t3 and reports errors as notifications", async () => {
  let registered: { name: string; options: any } | undefined;
  const api = {
    registerCommand: (name: string, options: any) => { registered = { name, options }; },
    exec: async () => ({ stdout: "", stderr: "", code: 0, killed: false, truncated: false }),
  } as unknown as ExtensionAPI;
  t3Extension(api);
  assert.equal(registered?.name, "t3");
  assert.deepEqual(registered!.options.getArgumentCompletions("--o").map((item: any) => item.value), ["--open"]);
  const notices: string[] = [];
  const ctx = {
    isIdle: () => true,
    sessionManager: { getSessionFile: () => undefined },
    ui: { notify: (message: string) => { notices.push(message); } },
  };
  await registered!.options.handler("", ctx);
  assert.match(notices[0], /not saved to disk/);
});
