export const SESSION_STORAGE_KEY = "asknotes_session_id";
const SESSION_ID_REGEX = /^[A-Za-z0-9_-]{16,64}$/;

function createOpaqueId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`.slice(0, 32);
}

export function getOrCreateSessionId() {
  try {
    const existing = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && SESSION_ID_REGEX.test(existing)) {
      return existing;
    }
    const created = createOpaqueId();
    window.localStorage.setItem(SESSION_STORAGE_KEY, created);
    return created;
  } catch {
    return createOpaqueId();
  }
}

export function sessionHeaders(sessionId, extra = {}) {
  return {
    ...extra,
    ...(sessionId ? { "X-Session-Id": sessionId } : {}),
  };
}
