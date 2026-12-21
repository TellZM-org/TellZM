/**
 * Spec 079 T084, fourth round (UAT re-walk, finding R1): the API is restarted the way a deploy restarts it, with
 * two people typing in one page. A real API process (`src/index.ts`, its own shutdown code), a real second one
 * after it on the same port, the test's database and Redis, and two socket.io clients that each run the web's real
 * `PageLiveProvider` (loaded from apps/web at run time) and reconnect by themselves, as a browser tab does.
 *
 * The stop is made to take as long as it did on UAT between closing the sockets and closing the server
 * (`slow-worker-close.cjs`), so the clients' reconnects land on the process that is stopping.
 *
 * Checked: the stopping process takes no new connection; it exits without waiting for anyone; both tabs join the
 * next process by themselves and never leave live editing or the page's room; nothing either person typed (before,
 * during and after the restart) is missing or there twice, on either screen or in the stored rows; and no tab
 * called its text saved, or being saved, while it was not in the room.
 *
 * `RESTART_TEST_REPO` (another checkout's root): its API is the one started and its provider the one loaded, to see
 * what this test finds on another revision. Unset: this checkout.
 */
import { describe, it, expect, afterEach } from "vitest";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type * as Y from "yjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = process.env["RESTART_TEST_REPO"] ?? resolve(here, "../../../../..");
const API_DIR = resolve(REPO, "apps/api");
const PROVIDER_FILE = resolve(REPO, "apps/web/src/components/pages/doc/PageLiveProvider.ts");
const SLOW_CLOSE = resolve(here, "slow-worker-close.cjs");
/** How long the stop takes between closing the sockets and closing the server; the clients retry several times in it. */
const STOP_HOLD_MS = 1_500;

type LiveState = { save: string; phase: string; canEdit: boolean; synced: boolean; unconfirmed: boolean };
type Provider = {
  doc: Y.Doc;
  connect(): Promise<unknown>;
  getState(): LiveState;
  onState(cb: (state: LiveState) => void): () => void;
  hasUnconfirmedChanges(): boolean;
  destroy(): void;
};
type ProviderClass = new (socket: ClientSocket, pageId: string, user: { id: string; name: string; color: string }) => Provider;

type Envelope<T> = { success: true; data: T } | { success: false; error: { code: string; message: string } };

const children: ChildProcess[] = [];
const sockets: ClientSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect();
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
    }
  }
});

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type TextLike = { length: number; insert(index: number, text: string): void };
type ElementLike = { get(index: number): unknown; toString(): string };

function isElementLike(value: unknown): value is ElementLike {
  return typeof value === "object" && value !== null && "get" in value && typeof value.get === "function";
}

function isTextLike(value: unknown): value is TextLike {
  return typeof value === "object" && value !== null && "length" in value && typeof value.length === "number" && "insert" in value && typeof value.insert === "function";
}

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await pause(25);
  }
}

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (address !== null && typeof address === "object" ? done(address.port) : fail(new Error("no port"))));
    });
  });
}

/** A real API process on `port`, against the test's database and Redis. Resolves once it answers ready. */
async function startApi(port: number, log: string[]): Promise<ChildProcess> {
  const databaseUrl = process.env["DATABASE_URL"];
  const redisUrl = process.env["REDIS_URL"];
  if (!databaseUrl || !redisUrl) throw new Error("DATABASE_URL and REDIS_URL must come from the API test global-setup");
  const child = spawn(process.execPath, ["--require", SLOW_CLOSE, "--import", "tsx", "src/index.ts"], {
    cwd: API_DIR,
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      APP_URL: "http://localhost:3999",
      API_PUBLIC_URL: "http://localhost:3998",
      REALTIME_ENABLED: "true",
      DEMO_COMPANION_ENABLED: "1",
      CLERK_SECRET_KEY: "sk_live_restarttestplaceholderrestart",
      CLERK_PUBLISHABLE_KEY: "pk_live_Y2xlcmsucmVzdGFydC5pbnZhbGlkJA",
      ENCRYPTION_KEY: "0".repeat(64),
      JWT_SECRET: "restart-test-placeholder",
      WEBHOOK_HMAC_SECRET: "restart-test-placeholder",
      FILE_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
      SLOW_WORKER_CLOSE_MS: String(STOP_HOLD_MS),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout?.on("data", (chunk: Buffer) => log.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => log.push(chunk.toString()));
  try {
    await until(
      async () => {
        if (child.exitCode !== null) throw new Error(`the API process exited ${child.exitCode} before it was ready`);
        return fetch(`http://127.0.0.1:${port}/health/ready`).then((r) => r.ok, () => false);
      },
      "the API to be ready",
      90_000,
    );
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}; the end of its output:\n${log.join("").slice(-3000)}`);
  }
  return child;
}

describe.skipIf(!HAS_CLOUD_TREE)("a restart of the API with two people typing (T084 round 4)", () => {
  it(
    "the stopping process takes no new connection and exits at once; both tabs go on in the next one; nothing is missing or twice; nothing is called saved outside the room",
    async () => {
      const { PageLiveProvider } = (await import(/* @vite-ignore */ PROVIDER_FILE)) as { PageLiveProvider: ProviderClass };
      const port = await freePort();
      const base = `http://127.0.0.1:${port}`;
      const log: string[] = [];
      const first = await startApi(port, log);

      async function call<T>(token: string | null, method: string, path: string, body?: unknown): Promise<T> {
        const headers: Record<string, string> = { "x-tellzm-page-format": "doc-1" };
        if (token !== null) headers["Authorization"] = `Bearer demo:${token}`;
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const json = (await res.json()) as Envelope<T>;
        if (!json.success) throw new Error(`${method} ${path} answered ${res.status} ${json.error.code}`);
        return json.data;
      }

      // One demo sandbox, its owner and an editing companion, one page with a paragraph for each.
      const sandbox = await call<{ token: string; workspaceId: string }>(null, "POST", "/demo/sandbox", { label: "restart test" });
      const companion = await call<{ token: string }>(sandbox.token, "POST", "/demo/companion", { access: "edit" });
      const page = await call<{ id: string }>(sandbox.token, "POST", `/workspaces/${sandbox.workspaceId}/pages`, { title: "Restart" });
      const para = (text: string, position: number) => ({ op: "insert", data: { type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text }] }, position } });
      await call<unknown>(sandbox.token, "POST", `/pages/${page.id}/blocks/batch`, { operations: [para("A:", 0), para("B:", 1)] });

      type Tab = {
        label: string;
        socket: ClientSocket;
        provider: Provider;
        states: LiveState[];
        connects: number[];
        connectErrors: string[];
        sent: string[];
        typed: string[];
      };
      async function openTab(label: string, token: string): Promise<Tab> {
        // Polling first, then the upgrade, and reconnecting by itself: what a browser tab does, only sooner.
        const socket = ioClient(base, {
          auth: { token: `demo:${token}` },
          query: { workspaceId: sandbox.workspaceId },
          reconnection: true,
          reconnectionDelay: 100,
          reconnectionDelayMax: 400,
        });
        sockets.push(socket);
        const tab: Tab = { label, socket, provider: new PageLiveProvider(socket, page.id, { id: label, name: label, color: "#7C6FF7" }), states: [], connects: [], connectErrors: [], sent: [], typed: [] };
        socket.on("connect", () => tab.connects.push(Date.now()));
        socket.on("connect_error", (error: Error) => tab.connectErrors.push(error.message));
        socket.onAnyOutgoing((event: string) => {
          if (event === "page:leave") tab.sent.push(event);
        });
        await tab.provider.connect();
        expect(tab.provider.getState()).toMatchObject({ phase: "live", canEdit: true });
        // Every state from here on: the tab has the page's document and the person can type.
        tab.provider.onState((state) => tab.states.push(state));
        return tab;
      }
      const a = await openTab("A", sandbox.token);
      const b = await openTab("B", companion.token);
      const tabs = [a, b];

      const textOf = (doc: Y.Doc): string => doc.getXmlFragment("default").toString();
      /** Types the tab's next token at the end of its own paragraph, as the editor would (a local transaction). */
      function type(tab: Tab): void {
        // By shape, not by class: with RESTART_TEST_REPO the provider's document comes from that checkout's copy of Yjs.
        const nodes: unknown[] = tab.provider.doc.getXmlFragment("default").toArray();
        const text = nodes.filter(isElementLike).find((node) => node.toString().includes(`${tab.label}:`))?.get(0);
        if (!isTextLike(text)) throw new Error(`${tab.label} has no paragraph of its own`);
        const token = `[${tab.label}${String(tab.typed.length + 1).padStart(4, "0")}]`;
        tab.provider.doc.transact(() => text.insert(text.length, ` ${token}`));
        tab.typed.push(token);
      }
      let typing = true;
      let typingFailed: unknown = null;
      const typist = (async () => {
        while (typing) {
          for (const tab of tabs) type(tab);
          await pause(40);
        }
      })().catch((err: unknown) => {
        typingFailed = err;
      });

      await pause(1_000);
      const before = tabs.map((tab) => tab.typed.length);

      // ── The restart: SIGTERM, as a deploy sends it; the next process on the same port once this one is gone ──
      const termAt = Date.now();
      const gone = new Promise<number | null>((done) => first.once("exit", (code) => done(code)));
      first.kill("SIGTERM");
      const exitCode = await gone;
      const goneAt = Date.now();
      await startApi(port, log);

      await until(() => tabs.every((tab) => tab.provider.getState().phase === "live" && tab.provider.getState().save !== "offline"), "both tabs in the next process's room", 60_000);
      await pause(1_000); // and they go on typing there
      typing = false;
      await typist;
      if (typingFailed !== null) throw typingFailed;
      await until(() => tabs.every((tab) => tab.provider.getState().save === "saved" && !tab.provider.hasUnconfirmedChanges()), "both tabs saved", 60_000);
      await until(() => textOf(a.provider.doc) === textOf(b.provider.doc), "both tabs showing the same document");

      // The stop: at once after its hold, with a clean exit, and no tab was taken by the process while it was leaving.
      expect(exitCode).toBe(0);
      expect(goneAt - termAt).toBeLessThan(STOP_HOLD_MS + 5_000);
      for (const tab of tabs) {
        const duringStop = tab.connects.filter((t) => t > termAt && t <= goneAt);
        expect(duringStop, `${tab.label}: connections taken by the stopping process`).toEqual([]);
        expect(tab.connects.length, `${tab.label}: connected at the start and to the next process`).toBe(2);
        // Refused attempts are transport errors, which the client retries; never an answer the web takes as final.
        expect(tab.connectErrors.filter((message) => ["FORBIDDEN", "UNAUTHORIZED", "UNAVAILABLE"].includes(message))).toEqual([]);
      }

      // No tab stopped: still live and editable with the document it had, never refused, and it never left the room.
      for (const tab of tabs) {
        expect(tab.provider.getState()).toMatchObject({ phase: "live", canEdit: true, synced: true, save: "saved" });
        expect(tab.states.map((s) => s.phase).filter((phase) => phase === "refused" || phase === "gone")).toEqual([]);
        expect(tab.states.every((s) => s.canEdit && s.synced), `${tab.label} could type all along`).toBe(true);
        expect(tab.sent).toEqual([]);
        // "Saved" and "Saving…" only in the room: outside it (disconnected, or a join not answered) it is Offline.
        expect(tab.states.filter((s) => s.phase !== "live" && s.save !== "offline").map((s) => `${s.phase}:${s.save}`)).toEqual([]);
        // Typing went on through the restart.
        expect(tab.typed.length).toBeGreaterThan(before[tabs.indexOf(tab)]! + 20);
      }

      // Nothing missing, nothing twice: on both screens and in the rows the next process stored.
      const everyone = [...a.typed, ...b.typed];
      const count = (text: string, token: string): number => text.split(token).length - 1;
      for (const tab of tabs) {
        const screen = textOf(tab.provider.doc);
        expect(everyone.filter((token) => count(screen, token) !== 1), `${tab.label}'s screen`).toEqual([]);
      }
      let rows = "";
      await until(
        async () => {
          const stored = await call<{ blocks?: Array<{ plainText?: string | null; content?: unknown }> }>(sandbox.token, "GET", `/pages/${page.id}`);
          rows = (stored.blocks ?? []).map((block) => JSON.stringify(block.content)).join("\n");
          return everyone.every((token) => count(rows, token) >= 1);
        },
        "the stored rows to hold everything typed",
        60_000,
      );
      expect(everyone.filter((token) => count(rows, token) !== 1), "the stored rows").toEqual([]);

      for (const tab of tabs) tab.provider.destroy();
    },
    240_000,
  );
});
