// Baileys debe cargarse después de preparar los dos módulos de Signal.
import { prepareSignal } from "./signal-tuning.mjs";
export type { HardwareProfile } from "./aura-runtime.ts";

await prepareSignal();
await import("./aura-runtime.ts");
