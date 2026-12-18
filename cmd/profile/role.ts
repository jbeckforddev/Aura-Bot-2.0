import type { CommandContext } from "../../types/index.d.ts";
import { profileTarget } from "../../core/profileConfig.ts";

export default {
  name: ["role", "getrole", "myrole"],
  description: "Muestra el rango efectivo de tu cuenta o de un usuario mencionado/respondido.",
  category: "profile",
  async run(ctx: CommandContext) {
    const target = await profileTarget(ctx);
    const roles = ctx.db.hasRoles(target, ["owner", "coowner", "mod", "premium"]);
    const role = roles.owner
      ? "Owner"
      : roles.coowner
        ? "Co-Owner"
        : roles.mod
          ? "Moderador"
          : roles.premium
            ? "VIP"
            : "Usuario";
    const isSelf = target === ctx.sender;
    const text = `🛡️ Rol de ${isSelf ? "tu cuenta" : "@" + target.split("@")[0]}: *${role}*`;
    return ctx.reply(isSelf ? text : { text, mentions: [target] });
  },
};
