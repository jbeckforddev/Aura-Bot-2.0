import type { CommandContext } from "../../types/index.d.ts";
import { runGachaAction } from "../../core/gachaActions.ts";

export default {
  name: ["wimage","charimage","cimage","vw","viewwaifu","verwaifu","viewcharacter"],
  category: "gacha",
  description: "Muestra variantes en carrusel o una ficha individual por ID.",
  groupOnly: true,
  async run(ctx: CommandContext) {
    return runGachaAction(ctx, "wimage");
  },
};

// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
