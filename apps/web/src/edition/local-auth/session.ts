import type { AuthTokenResponse } from "@axon/shared-types";
import { API_URL } from "../../lib/api-client";
import { PUBLIC_ROUTE_PATTERNS } from "../../lib/public-routes";
import { tokenSubject } from "../../lib/token-subject";
import { patternToRegExp } from "../auth-server";
import { publicRoutePatterns } from "../site";
import { authPost, retryAfterSeconds } from "./auth-fetch";

/**
 * Who is signed in, for this tab. The session itself is a cookie that scripts cannot read; what is
 * kept here is the 60-second token that the API accepts, in memory only.
 */
export type AuthSessionState =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "signed-in"; userId: string };

/** What the API says about the cookie. "unknown" is no answer at all, and never means signed out. */
type Answer =
  | { kind: "token"; token: string; userId: string }
  | { kind: "no-session" }
  | { kind: "unknown"; retryAfterMs: number };

const TOKEN_FRESH_MS = 45_000;
const AWAY_MS = 60_000;

const LOADING: AuthSessionState = { kind: "loading" };
const SIGNED_OUT: AuthSessionState = { kind: "signed-out" };

let state: AuthSessionState = LOADING;
let token: { value: string; receivedAt: number } | null = null;
/** Goes up when the session changes hands: an answer asked for before that is worth nothing. */
let generation = 0;
let asking: { generation: number; answer: Promise<Answer> } | null = null;
let loading: Promise<void> | null = null;
let tabs: BroadcastChannel | null = null;
let begun = false;
const listeners = new Set<() => void>();

/** Listeners hear about a change of person, not about every new token: each one redraws components. */
function setState(next: AuthSessionState): void {
  const samePerson = next.kind === "signed-in" && state.kind === "signed-in" && next.userId === state.userId;
  if (next === state || samePerson) return;
  state = next;
  listeners.forEach((listener) => listener());
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function requestToken(): Promise<Answer> {
  try {
    const response = await fetch(`${API_URL}/auth/token`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const body = (await response.json()) as { data?: AuthTokenResponse; error?: { code?: string } };
    if (response.status === 401 && body.error?.code === "AUTH_NO_SESSION") return { kind: "no-session" };
    const value = response.ok ? body.data?.token : undefined;
    const userId = value ? tokenSubject(value) : null;
    if (value && userId) return { kind: "token", token: value, userId };
    return { kind: "unknown", retryAfterMs: (retryAfterSeconds(response) ?? 0) * 1000 };
  } catch {
    return { kind: "unknown", retryAfterMs: 0 }; // offline, or an answer that is not ours
  }
}

/** Asks once for everybody who wants a token now. */
function ask(): Promise<Answer> {
  if (asking?.generation === generation) return asking.answer;
  const askedIn = generation;
  const answer = requestToken().then((result) => {
    if (askedIn !== generation) return state.kind === "signed-out" ? ({ kind: "no-session" } as const) : ask();
    asking = null;
    if (result.kind === "token") {
      token = { value: result.token, receivedAt: Date.now() };
      setState({ kind: "signed-in", userId: result.userId });
    } else if (result.kind === "no-session") {
      endSession();
    }
    return result;
  });
  asking = { generation: askedIn, answer };
  return answer;
}

function forget(next: AuthSessionState): void {
  generation += 1;
  token = null;
  setState(next);
}

/** The session is gone without this tab asking for it. A page that needs one leaves for the sign-in page. */
function endSession(): void {
  forget(SIGNED_OUT);
  const { pathname, search, hash } = window.location;
  const isPublic = [...PUBLIC_ROUTE_PATTERNS, ...publicRoutePatterns].some((p) => patternToRegExp(p).test(pathname));
  if (isPublic) return;
  window.location.assign(`/sign-in?redirect_url=${encodeURIComponent(pathname + search + hash)}`);
}

/** Until the API has said who is signed in, with growing waits while it cannot be reached. */
function load(): Promise<void> {
  loading ??= (async () => {
    for (let pause = 500; state.kind === "loading"; pause = Math.min(pause * 2, 8_000)) {
      const answer = await ask();
      if (answer.kind === "unknown") await wait(Math.max(pause, Math.min(answer.retryAfterMs, 30_000)));
    }
  })().finally(() => {
    loading = null;
  });
  return loading;
}

function begin(): void {
  if (begun) return;
  begun = true;
  if (typeof BroadcastChannel !== "undefined") {
    tabs = new BroadcastChannel("tellzm-auth"); // one channel per tab: it never hears its own messages
    tabs.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data === "signed-out" && state.kind !== "signed-out") endSession();
      if (event.data === "signed-in") {
        // Perhaps another person, so the token kept here is not used again.
        forget(state.kind === "signed-in" ? state : LOADING);
        void (state.kind === "loading" ? load() : ask());
      }
    };
  }
  let hiddenSince: number | null = null;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenSince = Date.now();
      return;
    }
    const away = hiddenSince === null ? 0 : Date.now() - hiddenSince;
    hiddenSince = null;
    if (away > AWAY_MS && state.kind === "signed-in") void ask();
  });
  void load();
}

export function subscribeSession(listener: () => void): () => void {
  begin();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getSession = (): AuthSessionState => state;
export const getServerSession = (): AuthSessionState => LOADING;

/** A token for a request; null when nobody is signed in. Rejects when the API cannot say. */
export async function getToken(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  begin();
  if (state.kind === "loading") await load();
  if (state.kind === "signed-out") return null;
  // By this computer's own clock from receipt to now, because the clock itself may be wrong.
  const age = token ? Date.now() - token.receivedAt : -1;
  if (token && age >= 0 && age < TOKEN_FRESH_MS) return token.value;

  let answer = await ask();
  if (answer.kind === "unknown") {
    await wait(Math.min(Math.max(answer.retryAfterMs, 500), 5_000));
    answer = await ask();
  }
  if (answer.kind === "unknown") throw new Error("Could not reach the server to renew your session.");
  return answer.kind === "token" ? answer.token : null;
}

/** After a sign-in in this tab, which then loads a new page. */
export function tellTabsSignedIn(): void {
  begin();
  tabs?.postMessage("signed-in");
}

/** Throws when the API did not end the session: nothing is then shown as signed out. */
export async function signOut(): Promise<void> {
  await authPost("/auth/sign-out");
  forget(SIGNED_OUT);
  tabs?.postMessage("signed-out");
}
