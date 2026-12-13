import type { GroupParticipant } from "baileys";
import { LRUCache } from "lru-cache";

// Cada actualización de metadatos reemplaza el arreglo de participantes.
// Acotar por participantes evita retener miles de grupos grandes.
const indexes = new LRUCache<
  GroupParticipant[],
  { length: number; index: Map<string, number> }
>({
  maxSize: 50_000,
  sizeCalculation: (_, participants) => Math.max(1, participants.length),
  ttl: 5 * 60_000,
});

export function findParticipant(
  participants: GroupParticipant[],
  jid: string,
  lid: string,
) {
  const cached = indexes.get(participants);
  let index = cached?.index;
  if (!index || cached?.length !== participants.length) {
    index = new Map();
    for (let i = 0; i < participants.length; i++) {
      const p = participants[i];
      const id = cleanJid(p.id);
      if (!index.has(id)) index.set(id, i);
      if (p.lid) {
        const alias = cleanJid(p.lid);
        if (!index.has(alias)) index.set(alias, i);
      }
    }
    indexes.set(participants, { length: participants.length, index });
  }
  // Conservar el primer resultado de Array.find incluso con dos alias.
  const pos = Math.min(
    index.get(jid) ?? Infinity,
    lid ? (index.get(lid) ?? Infinity) : Infinity,
  );
  const match = participants[pos];
  if (!match) return undefined;
  // Una reordenación en el mismo arreglo nunca debe otorgar permisos ajenos.
  const id = cleanJid(match.id);
  const alias = cleanJid(match.lid);
  if (id === jid || alias === jid || (lid && (id === lid || alias === lid)))
    return match;
  indexes.delete(participants);
  return undefined;
}

export function cleanJid(jid = "") {
  if (!jid) return "";

  const raw = String(jid).trim();
  if (!raw.includes(":")) return raw;
  const atIndex = raw.lastIndexOf("@");

  if (atIndex === -1) {
    return raw.split(":")[0];
  }

  const userPart = raw.slice(0, atIndex).split(":")[0];
  const domainPart = raw.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}
