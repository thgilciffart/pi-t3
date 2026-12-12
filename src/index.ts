import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink } from "@earendil-works/pi-tui";
import { candidateFor, desktopLink, importedThread, isInside, piSessionsDir, scratchFolder, T3Cli, T3Error, type Exec, type T3Thread } from "./t3.ts";

const OPEN_AND_QUIT = "Open in T3 Code and quit Pi";
const OPEN = "Open in T3 Code";
const DONE = "Done";

function openCommand(url: string): [string, string[]] {
  if (process.platform === "darwin") return ["open", [url]];
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  return ["xdg-open", [url]];
}

/** Links that open the thread, the desktop app's first: the https link opens T3's web app in a browser. */
function threadLinks(thread: T3Thread): string[] {
  return [thread.link && desktopLink(thread.link), thread.link].filter((url): url is string => !!url);
}

/**
 * An "Open in T3 Code" link. Pi opens OSC 8 links on a plain click, while bare URLs need
 * Shift+click because Pi captures the mouse. Pi dims status text, so the link drops the dim,
 * takes the theme's accent color, then restores the dim style.
 * Without hyperlink support, shows the URL.
 */
function openLink(ctx: ExtensionCommandContext, thread: T3Thread, tone: "dim" | "warning"): string {
  const url = threadLinks(thread)[0];
  if (!url) return "";
  if (!ctx.hasUI || !getCapabilities().hyperlinks) return `Open in T3 Code: ${url}`;
  const theme = ctx.ui.theme;
  const label = theme ? theme.fg("accent", "Open in T3 Code") : "Open in T3 Code";
  return `\x1b[22m${hyperlink(label, url)}${theme ? theme.getFgAnsi(tone) : ""}`;
}

const PROGRESS_WIDGET = "pi-t3-progress";

/** A line above the editor whose dots cycle (. .. ...) while T3 Code works. */
function progress(ctx: ExtensionCommandContext, message: string) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let announced = false;
  let dots = 0;
  const draw = () => ctx.ui.setWidget(PROGRESS_WIDGET, [ctx.ui.theme.fg("dim", message + ".".repeat(dots + 1))]);
  return {
    start() {
      if (!ctx.hasUI) {
        if (!announced) ctx.ui.notify(`${message}...`, "info");
        announced = true;
        return;
      }
      if (timer) return;
      dots = 0;
      draw();
      timer = setInterval(() => { dots = (dots + 1) % 3; draw(); }, 400);
      timer.unref?.();
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = undefined;
      ctx.ui.setWidget(PROGRESS_WIDGET, undefined);
    },
  };
}

async function openThread(exec: Exec, thread: T3Thread): Promise<boolean> {
  const targets = threadLinks(thread);
  for (const url of targets) {
    const [command, args] = openCommand(url);
    try {
      if ((await exec(command, args, { timeout: 15_000 })).code === 0) return true;
    } catch { /* try the next link */ }
  }
  return false;
}

export async function importCurrentSession(ctx: ExtensionCommandContext, cli: T3Cli, exec: Exec, args = ""): Promise<void> {
  const flags = new Set(args.trim().split(/\s+/).filter(Boolean));
  const unknown = [...flags].filter((flag) => flag !== "--open" && flag !== "--no-open");
  if (unknown.length) throw new T3Error(`Unknown option ${unknown[0]}. Usage: /t3 [--open | --no-open]`);

  if (!ctx.isIdle()) {
    ctx.ui.notify("Waiting for the current turn to finish before importing...", "info");
    await ctx.waitForIdle();
  }

  const sessionFile = ctx.sessionManager.getSessionFile();
  if (!sessionFile) throw new T3Error("This session is not saved to disk (--no-session), so T3 Code cannot import it.");
  if (!existsSync(sessionFile)) throw new T3Error("Pi saves a session after the first reply. Send a message, then run /t3 again.");
  const sessionsDir = piSessionsDir();
  if (!isInside(resolve(sessionFile), sessionsDir)) {
    ctx.ui.notify(`T3 Code looks for Pi sessions in ${sessionsDir}, but this session is stored at ${sessionFile}. The import may not find it.`, "warning");
  }
  const sessionId = ctx.sessionManager.getSessionId();
  const cwd = ctx.sessionManager.getCwd?.() ?? ctx.cwd;

  const importing = progress(ctx, "Importing into T3 Code");
  importing.start();
  try {
    await importAndAsk(ctx, cli, exec, flags, { sessionFile, sessionsDir, sessionId, cwd }, importing);
  } finally {
    importing.stop();
  }
}

async function importAndAsk(
  ctx: ExtensionCommandContext,
  cli: T3Cli,
  exec: Exec,
  flags: Set<string>,
  { sessionFile, sessionsDir, sessionId, cwd }: { sessionFile: string; sessionsDir: string; sessionId: string; cwd: string },
  importing: ReturnType<typeof progress>,
): Promise<void> {
  const origin = await cli.serverOrigin();
  // Scanning refreshes T3's session cache, so a session saved moments ago is visible.
  const findCandidate = () => cli.withToken(async (token) => candidateFor(cwd, await cli.scan({ origin, token })));
  let candidate = await findCandidate();
  if (!candidate) {
    const scratch = scratchFolder(cwd);
    if (scratch) {
      throw new T3Error(`T3 Code does not import sessions started in ${scratch} (${cwd}). Start Pi in a project folder and run /t3 there.`);
    }
    throw new T3Error(`T3 Code did not find this Pi session. Check that ${sessionFile} is in ${sessionsDir} and that the Pi provider is enabled in T3 Code.`);
  }
  if (!candidate.projectId) {
    const root = candidate.path;
    importing.stop();
    if (!ctx.hasUI || !await ctx.ui.confirm("Add a T3 Code project?", `T3 Code has no project for ${root}.\nAdd it as a project?`)) {
      throw new T3Error(`T3 Code has no project for ${root}. Add one with: t3 project add ${root}`);
    }
    importing.start();
    await cli.addProject(root);
    candidate = await findCandidate();
    if (!candidate?.projectId) throw new T3Error(`T3 Code added ${root} but did not file this session under it.`);
  }
  const { projectId, path: workspaceRoot } = candidate as { projectId: string; path: string };

  const existing = importedThread((await cli.listThreads(projectId)) ?? [], sessionId);
  const { result, thread } = await cli.withToken(async (token) => {
    const result = await cli.importSessions(projectId, workspaceRoot, { origin, token });
    const thread = importedThread((await cli.listThreads(projectId)) ?? [], sessionId);
    // T3 files every imported thread as settled. Bring back only this one, since it is the conversation being handed over.
    if (thread?.settled) {
      await cli.unsettle(thread.threadId, { origin, token }).catch((error) => {
        ctx.ui.notify(`The thread is in T3 Code's Settled list: could not move it back (${error instanceof Error ? error.message : String(error)}).`, "warning");
      });
    }
    return { result, thread };
  });
  if (!thread) {
    throw new T3Error(`T3 Code imported ${result.importedCount} session(s) but not this one. Sessions older than 30 days, outside the project, or without messages are skipped.`);
  }
  const others = Math.max(0, result.importedCount - (existing ? 0 : 1));
  const headline = existing ? `"${thread.title}" is already in T3 Code.` : `Imported "${thread.title}" into T3 Code.`;
  const othersLine = others ? `T3 Code also imported ${others} other recent session(s) from this project.` : "";
  const summary = [headline, othersLine].filter(Boolean).join("\n");

  importing.stop();
  let choice = flags.has("--open") ? OPEN : flags.has("--no-open") ? DONE : undefined;
  if (!choice && ctx.hasUI) {
    choice = await ctx.ui.select(`${summary}\n\nT3 Code continues this same session file. Keep chatting in one place at a time.`, [OPEN_AND_QUIT, OPEN, DONE]);
  }
  if (choice === OPEN || choice === OPEN_AND_QUIT) {
    if (!await openThread(exec, thread)) ctx.ui.notify(`Could not open T3 Code automatically. ${openLink(ctx, thread, "warning")}`, "warning");
    if (choice === OPEN_AND_QUIT) { ctx.shutdown(); return; }
  }
  ctx.ui.notify([`${headline} ${openLink(ctx, thread, "dim")}`.trimEnd(), othersLine].filter(Boolean).join("\n"), "info");
}

export default function t3Extension(pi: ExtensionAPI): void {
  let busy = false;
  const exec: Exec = (command, args, options) => pi.exec(command, args, options);
  pi.registerCommand("t3", {
    description: "Import this session into T3 Code and open it there",
    getArgumentCompletions: (prefix) => {
      const items = [
        { value: "--open", label: "--open", description: "Open the thread in T3 Code without asking" },
        { value: "--no-open", label: "--no-open", description: "Import only" },
      ].filter((item) => item.value.startsWith(prefix));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
      if (busy) { ctx.ui.notify("An import is already running.", "warning"); return; }
      busy = true;
      try {
        await importCurrentSession(ctx, new T3Cli(exec), exec, args);
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      } finally {
        busy = false;
      }
    },
  });
}
