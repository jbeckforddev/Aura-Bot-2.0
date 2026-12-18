const REQUEST_TTL_MS = 5 * 60 * 1000;
const GRANT_TTL_MS = 3 * 60 * 1000;
type PermissionKind = "link" | "status" | "both";
type Entry = { expiresAt: number; kind: PermissionKind };
const grants = new Map<string, Entry>();
const requests = new Map<string, { kind: PermissionKind; expiresAt: number }>();

function clean(value: unknown): string {
  return String(value || "").trim().replace(/:\\d+(?=@)/, "").toLowerCase();
}
function key(group: string, user: string): string {
  return `${clean(group)}:${clean(user)}`;
}
function alive<T extends { expiresAt: number }>(map: Map<string, T>, id: string): T | undefined {
  const value = map.get(id);
  if (!value) return undefined;
  if (value.expiresAt <= Date.now()) { map.delete(id); return undefined; }
  return value;
}
export function createGroupPermissionRequest(group: string, user: string, kind: PermissionKind): void {
  requests.set(key(group, user), { kind, expiresAt: Date.now() + REQUEST_TTL_MS });
}
export function findGroupPermissionRequest(group: string, user: string) {
  return alive(requests, key(group, user));
}
export function grantTemporaryGroupPermission(group: string, user: string, kind?: PermissionKind): boolean {
  const id = key(group, user);
  const request = alive(requests, id);
  if (!request) return false;
  grants.set(id, { kind: kind || request.kind, expiresAt: Date.now() + GRANT_TTL_MS });
  requests.delete(id);
  return true;
}
export function grantTemporaryGroupPermissionDirect(
  group: string,
  user: string,
  kind: PermissionKind = "both",
): void {
  grants.set(key(group, user), { kind, expiresAt: Date.now() + GRANT_TTL_MS });
  requests.delete(key(group, user));
}
export function hasTemporaryGroupPermission(group: string, identities: unknown[], kind: "link" | "status"): boolean {
  for (const identity of identities) {
    const entry = alive(grants, key(group, String(identity || "")));
    if (entry && (entry.kind === "both" || entry.kind === kind)) return true;
  }
  return false;
}
