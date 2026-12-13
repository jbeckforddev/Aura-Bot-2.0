// Persistent, group-scoped video mute state; no process-local expiration timers.
// -1 is the JSON-safe permanent sentinel; positive numbers are expiration timestamps.
export const PERMANENT_VIDEO_MUTE = -1;
export function videoMuteJid(value){const jid=String(value??"").trim().toLowerCase().replace(/:\d+(?=@)/,"");return /^\d+@(?:s\.whatsapp\.net|lid)$/.test(jid)?jid:"";}

export function activeVideoMutes(value, now = Date.now()) {
  const result = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return result;
  for (const [key, expiry] of Object.entries(value)) {
    const jid = videoMuteJid(key);
    if (!jid) continue;
    if (expiry === PERMANENT_VIDEO_MUTE) {
      result[jid] = PERMANENT_VIDEO_MUTE;
    } else if (typeof expiry === "number" && Number.isSafeInteger(expiry) && expiry > now && result[jid] !== PERMANENT_VIDEO_MUTE) {
      result[jid] = Math.max(result[jid] ?? 0, expiry);
    }
  }
  return result;
}

export function hasVideoMute(value,ids,now=Date.now()){const active=activeVideoMutes(value,now);return ids.some(id=>Boolean(active[videoMuteJid(id)]));}

export function isVideoMessage(value){let current=value;for(let depth=0;depth<8;depth++){if(!current||typeof current!=="object")return false;if(current.videoMessage||current.ptvMessage)return true;if(typeof current.documentMessage?.mimetype==="string"&&/^video\//i.test(current.documentMessage.mimetype))return true;const wrapper=["ephemeralMessage","viewOnceMessage","viewOnceMessageV2","viewOnceMessageV2Extension","documentWithCaptionMessage","deviceSentMessage"].map(key=>current[key]).find(item=>item?.message);if(!wrapper)return false;current=wrapper.message;}return false;}

export function videoMuteDuration(args) {
  const input = args.join(" ").trim().toLowerCase();
  if (!input || ["permanente", "indefinido", "indefinida", "perm", "forever", "permanent"].includes(input)) {
    return { ms: null, label: "Indefinida (hasta unmutevideo)" };
  }
  const match = input.match(/^(\d+)\s*(m|min|minuto|minutos|h|hora|horas|d|dia|dias|día|días)$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  const factor = unit.startsWith("m") ? 60000 : unit.startsWith("h") ? 3600000 : 86400000;
  const ms = amount * factor;
  if (!Number.isSafeInteger(ms) || ms <= 0 || !Number.isSafeInteger(Date.now()+ms)) return null;
  return {ms, label: amount+" "+(factor===60000?"minuto(s)":factor===3600000?"hora(s)":"día(s)")};
}

export function expiryForVideoMute(duration, now = Date.now()) {
  return duration.ms === null ? PERMANENT_VIDEO_MUTE : now + duration.ms;
}

export function canManageMute(ctx){return ctx.isGroup===true&&ctx.isAdmin===true;}
