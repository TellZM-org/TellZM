import type { UserDTO } from "@axon/shared-types";
import type { EditionAuthUser } from "../../edition-types/auth";
import { API_URL } from "../../lib/api-client";
import { getToken } from "./session";

/** One profile for every component that asks. The same object until it changes: callers list it as a dependency. */
type Profile = { userId: string; user: EditionAuthUser | null; loaded: boolean };

const RETRY_AFTER_MS = [1_000, 5_000];

let profile: Profile | null = null;
const listeners = new Set<() => void>();

function set(next: Profile): void {
  profile = next;
  listeners.forEach((listener) => listener());
}

async function fetchUser(userId: string): Promise<EditionAuthUser> {
  const response = await fetch(`${API_URL}/users/me`, { headers: { Authorization: `Bearer ${await getToken()}` } });
  if (!response.ok) throw new Error(`GET /users/me answered ${response.status}`);
  const { data } = (await response.json()) as { data: UserDTO };
  const fullName = data.name?.trim() || null;
  return {
    id: userId,
    firstName: fullName?.split(/\s+/)[0] ?? null,
    fullName,
    email: data.email,
    imageUrl: data.avatarUrl,
  };
}

export function subscribeProfile(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getProfile = (): Profile | null => profile;
export const getServerProfile = (): Profile | null => null;

export function loadProfile(userId: string, attempt = 0): void {
  if (attempt === 0) {
    if (profile?.userId === userId) return;
    set({ userId, user: null, loaded: false });
  }
  fetchUser(userId).then(
    (user) => {
      if (profile?.userId === userId) set({ userId, user, loaded: true });
    },
    () => {
      if (profile?.userId !== userId) return;
      const pause = RETRY_AFTER_MS[attempt];
      if (pause === undefined) set({ userId, user: null, loaded: true });
      else setTimeout(() => loadProfile(userId, attempt + 1), pause);
    },
  );
}
