const OWNER_CONFIRMATION_TTL_MS = 60_000;
const pendingOwnerConfirmations = new Map<string, number>();

function confirmationKey(actor: string, target: string): string {
  return `${String(actor ?? "").trim().toLowerCase()}\u0000${String(target ?? "").trim().toLowerCase()}`;
}

function purgeExpired(now: number): void {
  for (const [key, expiresAt] of pendingOwnerConfirmations) {
    if (expiresAt <= now) pendingOwnerConfirmations.delete(key);
  }
}

export function requestOwnerRoleConfirmation(
  actor: string,
  target: string,
  now = Date.now(),
): boolean {
  const key = confirmationKey(actor, target);
  if (!key.split("\u0000").every(Boolean)) return false;
  purgeExpired(now);
  pendingOwnerConfirmations.set(key, now + OWNER_CONFIRMATION_TTL_MS);
  return true;
}

export function consumeOwnerRoleConfirmation(
  actor: string,
  target: string,
  now = Date.now(),
): boolean {
  const key = confirmationKey(actor, target);
  if (!key.split("\u0000").every(Boolean)) return false;
  purgeExpired(now);
  const expiresAt = pendingOwnerConfirmations.get(key);
  pendingOwnerConfirmations.delete(key);
  return expiresAt !== undefined && expiresAt > now;
}
