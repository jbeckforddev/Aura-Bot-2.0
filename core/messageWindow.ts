// Las llegadas están ordenadas por tiempo. Consultar un ID no renueva su plazo.
// Un solo temporizador para todos los sockets, con trabajo acotado por turno.
const pending = new Set<MessageWindow>();
let timer: NodeJS.Timeout | undefined;

function schedule() {
  if (timer || !pending.size) return;
  timer = setTimeout(() => {
    timer = undefined;
    const now = performance.now();
    const count = Math.min(8, pending.size);
    for (let i = 0; i < count; i++) {
      const window = pending.values().next().value;
      if (!window) break;
      pending.delete(window);
      window.expire(now);
      if (window.size) pending.add(window);
    }
    schedule();
  }, 100);
  timer.unref();
}

export class MessageWindow {
  private readonly deadlines = new Map<string, number>();
  private readonly limit: number;
  private readonly ttl: number;
  constructor(limit: number, ttl = 120_000) {
    this.limit = limit;
    this.ttl = ttl;
  }

  get size() {
    return this.deadlines.size;
  }

  has(key: string) {
    const until = this.deadlines.get(key);
    if (until === undefined) return false;
    if (until > performance.now()) return true;
    this.deadlines.delete(key);
    return false;
  }

  add(key: string) {
    this.deadlines.delete(key);
    if (this.size >= this.limit) {
      const first = this.deadlines.keys().next().value;
      if (first !== undefined) this.deadlines.delete(first);
    }
    this.deadlines.set(key, performance.now() + this.ttl);
    if (!pending.has(this)) {
      pending.add(this);
      schedule();
    }
  }

  expire(now: number) {
    let removed = 0;
    for (const [id, until] of this.deadlines) {
      if (until > now) break;
      this.deadlines.delete(id);
      if (++removed >= 256) break;
    }
  }

  clear() {
    pending.delete(this);
    this.deadlines.clear();
  }
}
