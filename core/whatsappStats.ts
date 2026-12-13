// Campos opcionales del fork de Baileys. Leer solo tamaños, sin recorrer mensajes,
// claves o identidades. No guardar referencias a los sockets entre consultas.
type Sized = { size?: number };
type SocketView = {
  signalRepository?: {
    lidMapping?: {
      mappingCache?: Sized;
      inflightLIDLookups?: Sized;
      inflightPNLookups?: Sized;
    };
  };
  messageRetryManager?: {
    recentMessagesMap?: Sized;
    retryCounters?: Sized;
    baseKeys?: Sized;
    sessionRecreateHistory?: Sized;
    pendingPhoneRequests?: Record<string, unknown>;
  };
};

export function whatsappStats(sockets: Iterable<unknown>) {
  const totals = new Map<string, { entries: number; sockets: number }>();
  function add(label: string, n?: number) {
    if (typeof n !== "number" || !Number.isFinite(n)) return;
    const stat = totals.get(label) ?? { entries: 0, sockets: 0 };
    stat.entries += n;
    stat.sockets++;
    totals.set(label, stat);
  }
  for (const socket of new Set(sockets)) {
    const view = socket as SocketView;
    const lid = view?.signalRepository?.lidMapping;
    const retry = view?.messageRetryManager;
    add("Mapeos LID", lid?.mappingCache?.size);
    if (lid?.inflightLIDLookups && lid.inflightPNLookups)
      add(
        "Consultas LID/PN activas",
        (lid.inflightLIDLookups.size ?? 0) + (lid.inflightPNLookups.size ?? 0),
      );
    add("Mensajes para reenvío", retry?.recentMessagesMap?.size);
    add("Contadores de reintentos", retry?.retryCounters?.size);
    add("Claves base", retry?.baseKeys?.size);
    add("Historial de recreación", retry?.sessionRecreateHistory?.size);
    if (retry?.pendingPhoneRequests)
      add(
        "Solicitudes al teléfono",
        Object.keys(retry.pendingPhoneRequests).length,
      );
  }
  return [...totals].map(([label, stat]) => ({ label, ...stat }));
}
