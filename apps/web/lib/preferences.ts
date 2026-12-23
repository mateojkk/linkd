export interface UserProfile {
  displayName: string;
  username?: string;
  bio: string;
}

export interface AppSettings {
  defaultTtlMinutes: number; // 0 = never
  defaultSingleUse: boolean;
}

const PROFILE_PREFIX = "linkd:profile:v1:";
const SETTINGS_KEY = "linkd:settings:v1";

export const PROFILE_CHANGED_EVENT = "linkd:profile-changed";
export const SETTINGS_CHANGED_EVENT = "linkd:settings-changed";

export const DEFAULT_SETTINGS: AppSettings = {
  defaultTtlMinutes: 60,
  defaultSingleUse: true,
};

export function loadUserProfile(userKey: string): UserProfile {
  try {
    const raw = window.localStorage.getItem(`${PROFILE_PREFIX}${userKey}`);
    if (!raw) return { displayName: "", username: "", bio: "" };
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    return {
      displayName: typeof parsed.displayName === "string" ? parsed.displayName : "",
      username: typeof parsed.username === "string" ? parsed.username : "",
      bio: typeof parsed.bio === "string" ? parsed.bio : "",
    };
  } catch {
    return { displayName: "", username: "", bio: "" };
  }
}

export function saveUserProfile(userKey: string, profile: UserProfile): UserProfile {
  try {
    window.localStorage.setItem(`${PROFILE_PREFIX}${userKey}`, JSON.stringify(profile));
  } catch {
    // ignore
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(PROFILE_CHANGED_EVENT));
  }
  return profile;
}

export function loadAppSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      defaultTtlMinutes:
        typeof parsed.defaultTtlMinutes === "number"
          ? parsed.defaultTtlMinutes
          : DEFAULT_SETTINGS.defaultTtlMinutes,
      defaultSingleUse:
        typeof parsed.defaultSingleUse === "boolean"
          ? parsed.defaultSingleUse
          : DEFAULT_SETTINGS.defaultSingleUse,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveAppSettings(settings: AppSettings): AppSettings {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
  }
  return settings;
}
