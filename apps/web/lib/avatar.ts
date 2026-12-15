export interface UserAvatarData {
  name: string;
  variant: "doodles";
  color: string;
}

export const AVATAR_COLORS = [
  "#059669",
  "#00D85A",
  "#108DFB",
  "#00B4D8",
  "#2EC4B6",
  "#F2B562",
  "#F5B700",
  "#FF6A00",
  "#EE774D",
  "#FA167F",
  "#E11D48",
  "#3F3F46",
] as const;

const STORAGE_PREFIX = "linkd:avatar:v3:";
export const AVATAR_CHANGED_EVENT = "linkd:avatar-changed";

function randomInt(max: number): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % max;
  }
  return Math.floor(Math.random() * max);
}

export function pickRandomAvatarColor(exclude?: string): string {
  const pool = exclude ? AVATAR_COLORS.filter((c) => c !== exclude) : [...AVATAR_COLORS];
  return pool[randomInt(pool.length)] || AVATAR_COLORS[0];
}

export function saveUserAvatar(userKey: string, avatar: UserAvatarData): UserAvatarData {
  const storageKey = `${STORAGE_PREFIX}${userKey}`;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(avatar));
  } catch {
    // Private browsing or quota full: keep in memory.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(AVATAR_CHANGED_EVENT));
  }
  return avatar;
}

/**
 * Load an existing user's Alan Turing doodle avatar or generate one with
 * a randomly selected color the first time they sign up.
 */
export function getOrCreateUserAvatar(
  userKey: string,
  _label?: string | null
): UserAvatarData {
  const storageKey = `${STORAGE_PREFIX}${userKey}`;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserAvatarData>;
      if (parsed.color) {
        return {
          name: "Alan Turing",
          variant: "doodles",
          color: parsed.color,
        };
      }
    }
  } catch {
    // Ignore storage read errors and generate in memory.
  }

  const created: UserAvatarData = {
    name: "Alan Turing",
    variant: "doodles",
    color: pickRandomAvatarColor(),
  };
  return saveUserAvatar(userKey, created);
}
