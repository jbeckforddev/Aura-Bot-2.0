import type { CommandContext } from "../../types/index.d.ts";

export default {
  name: ["role", "getrole", "myrole"],
  description: "Muestra únicamente tu rango y permisos globales.",
  category: "profile",
  async run(ctx: CommandContext) {
    // Resolver por permisos efectivos del handler, no por el campo role
    // de la ficha de perfil, que puede estar desactualizado.
    const role = ctx.isOwner === true
      ? "Owner"
      : ctx.isCoOwner === true
        ? "Co-Owner"
        : ctx.isMod === true
          ? "Moderador"
          : ctx.isPremium === true
            ? "VIP"
            : "Usuario";

    return ctx.reply(`🛡️ Tu rol: *${role}*`);
  },
};
