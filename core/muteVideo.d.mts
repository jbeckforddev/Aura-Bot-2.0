export type VideoMutes = Record<string, number>;
export function videoMuteJid(value: unknown): string;
export function activeVideoMutes(value: unknown, now?: number): VideoMutes;
export function hasVideoMute(value: unknown, ids: unknown[], now?: number): boolean;
export function isVideoMessage(value: unknown): boolean;
export const PERMANENT_VIDEO_MUTE: -1;
export function videoMuteDuration(args: string[]): { ms: number | null; label: string } | null;
export function expiryForVideoMute(duration: { ms: number | null }, now?: number): number;
export function canManageMute(ctx: { isGroup: boolean; isAdmin: boolean }): boolean;
