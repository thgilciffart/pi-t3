import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { callRpc, type RpcOptions } from "./rpc.ts";

export interface ExecResult { stdout: string; stderr: string; code: number }
export type Exec = (command: string, args: string[], options?: { cwd?: string; timeout?: number }) => Promise<ExecResult>;

export interface T3Thread {
  threadId: string;
  projectId: string;
  title: string;
  link?: string;
  settled?: boolean;
}

export interface ScanCandidate {
  path: string;
  projectId?: string;
  sources: string[];
}

export class T3Error extends Error {}

// Only what /t3 needs: read the session list, import, and resolve threads.
const TOKEN_SCOPES = ["orchestration:read", "orchestration:operate", "filesystem:read", "filesystem:write"];

export function t3Home(env: NodeJS.ProcessEnv = process.env): string {
  return env.T3CODE_HOME ? resolve(env.T3CODE_HOME) : join(homedir(), ".t3");
}

/** Mirrors where T3 Code's Pi importer looks for session files. */
export function piSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PI_CODING_AGENT_SESSION_DIR) return resolve(env.PI_CODING_AGENT_SESSION_DIR);
  const agentDir = env.PI_CODING_AGENT_DIR ? resolve(env.PI_CODING_AGENT_DIR) : join(homedir(), ".pi", "agent");
  return join(agentDir, "sessions");
}

export function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Mirrors T3 Code's scanner, which treats the home folder, temp folders, Downloads and
 * T3's own folders as scratch space and never imports sessions started there.
 */
export function scratchFolder(cwd: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): string | undefined {
  const dir = resolve(cwd);
  if (dir === resolve(home)) return "your home folder";
  if ([tmpdir(), "/tmp", "/private/tmp"].some((tmp) => dir === resolve(tmp))) return "a temp folder";
  if (isInside(dir, join(home, "Downloads"))) return "Downloads";
  if (isInside(dir, t3Home(env))) return "T3 Code's own folder";
  return undefined;
}

/** Turns an app.t3.codes thread link into a link the desktop app opens directly. */
export function desktopLink(link: string): string | undefined {
  try {
    const url = new URL(link);
    const match = /^\/threads\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname);
    return match ? `t3code://threads/${match[1]}/${match[2]}` : undefined;
  } catch {
    return undefined;
  }
}

export class T3Cli {
  constructor(
    private readonly exec: Exec,
    private readonly bin = process.env.PI_T3_BIN || "t3",
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly rpc: typeof callRpc = callRpc,
  ) {}

  private async run(args: string[], cwd?: string): Promise<ExecResult> {
    let result: ExecResult;
    try {
      result = await this.exec(this.bin, args, { cwd, timeout: 60_000 });
    } catch (error) {
      throw new T3Error(`Could not run '${this.bin}'. Install the T3 Code CLI or set PI_T3_BIN. ${error instanceof Error ? error.message : ""}`.trim());
    }
    if (result.code === 127 || /ENOENT|command not found/i.test(result.stderr) && result.code !== 0) {
      throw new T3Error(`Could not run '${this.bin}'. Install the T3 Code CLI (open T3 Code once) or set PI_T3_BIN.`);
    }
    return result;
  }

  private static failure(result: ExecResult): string {
    return (result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`).split("\n").slice(-3).join("\n");
  }

  /** Threads of a project (id or path inside it), or undefined when no project matches. */
  async listThreads(project: string): Promise<T3Thread[] | undefined> {
    const result = await this.run(["thread", "list", "--project", project, "--json"]);
    if (result.code !== 0) {
      const message = T3Cli.failure(result);
      if (/No T3 Code project matches/i.test(message)) return undefined;
      throw new T3Error(message);
    }
    try {
      return JSON.parse(result.stdout) as T3Thread[];
    } catch {
      throw new T3Error("T3 Code returned an unexpected thread list.");
    }
  }

  async addProject(path: string): Promise<void> {
    const result = await this.run(["project", "add", path], path);
    if (result.code !== 0) throw new T3Error(`Could not add the T3 Code project: ${T3Cli.failure(result)}`);
  }

  async serverOrigin(): Promise<string> {
    const path = join(t3Home(this.env), "userdata", "server-runtime.json");
    let runtime: { origin?: string; pid?: number };
    try {
      runtime = JSON.parse(await readFile(path, "utf8"));
    } catch {
      throw new T3Error("T3 Code is not running. Start T3 Code, then run /t3 again.");
    }
    if (!runtime.origin) throw new T3Error(`T3 Code's runtime file has no server address: ${path}`);
    return runtime.origin;
  }

  /** Runs fn with a short-lived bearer token and revokes the token afterwards. */
  async withToken<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const args = ["auth", "session", "issue", "--json", "--ttl", "5m", "--label", "Pi /t3 import"];
    for (const scope of TOKEN_SCOPES) args.push("--scope", scope);
    const issued = await this.run(args);
    if (issued.code !== 0) throw new T3Error(`Could not get access to T3 Code: ${T3Cli.failure(issued)}`);
    let session: { sessionId?: string; token?: string };
    try { session = JSON.parse(issued.stdout); } catch { session = {}; }
    if (!session.token) throw new T3Error("T3 Code did not return an access token.");
    try {
      return await fn(session.token);
    } finally {
      if (session.sessionId) await this.run(["auth", "session", "revoke", session.sessionId]).catch(() => undefined);
    }
  }

  async scan(options: Omit<RpcOptions, "timeoutMs">): Promise<ScanCandidate[]> {
    const result = await this.rpc<{ candidates?: ScanCandidate[] }>("agentSessions.scan", {}, { ...options, timeoutMs: 120_000 });
    return result.candidates ?? [];
  }

  async importSessions(projectId: string, workspaceRoot: string, options: Omit<RpcOptions, "timeoutMs">): Promise<{ importedCount: number; skippedCount: number }> {
    return this.rpc("agentSessions.import", { projectId, expectedWorkspaceRoot: workspaceRoot }, { ...options, timeoutMs: 300_000 });
  }

  /** Moves a thread back to the inbox, as unsettling it in the app does. */
  async unsettle(threadId: string, options: Omit<RpcOptions, "timeoutMs">): Promise<void> {
    await this.rpc("orchestration.dispatchCommand", { type: "thread.unsettle", commandId: randomUUID(), threadId, reason: "user" }, { ...options, timeoutMs: 30_000 });
  }
}

/**
 * The scan candidate T3 Code files a session in cwd under: the deepest one containing cwd.
 * T3 groups sessions by repository, so a project at a parent folder (such as the home
 * directory) does not cover a nested repository; that repository gets its own candidate.
 */
export function candidateFor(cwd: string, candidates: ScanCandidate[]): ScanCandidate | undefined {
  return candidates
    .filter((candidate) => isInside(resolve(cwd), resolve(candidate.path)))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

/** T3 names imported threads import:<provider instance>:<session id>. */
export function importedThread(threads: T3Thread[], sessionId: string): T3Thread | undefined {
  return threads.find((thread) => thread.threadId.startsWith("import:") && thread.threadId.endsWith(`:${sessionId}`));
}
