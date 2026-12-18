import type { CommandContext } from "../../types/index.d.ts";
import { profileTarget, getEffectiveProfileRoles } from "../../core/profileConfig.ts";

export default {
  name: ["role"],
  description: "Muestra el rango efectivo de tu cuenta o de un usuario mencionado/respondido.",
  category: "profile",
  async run(ctx: CommandContext) {
    const target = await profileTarget(ctx);
    const roles = getEffectiveProfileRoles(ctx, target);
    const role = roles.owner
      ? "OWNER"
      : roles.coowner
        ? "CO-OWNER"
        : roles.mod
          ? "MODERADOR"
          : roles.premium
            ? "VIP"
            : "USUARIO";
    const isSelf = target === ctx.sender;
    const subject = isSelf ? "Tu cuenta" : "@" + target.split("@")[0];

    return ctx.reply({
      text: [
        "╭〔 🛡️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
        "┃ 𝐂𝐎𝐍𝐒𝐔𝐋𝐓𝐀 𝐃𝐄 𝐑𝐀𝐍𝐆𝐎",
        "╰━━━━━━━━━━━━⬣",
        "┃ 👤 Cuenta: " + subject,
        "┃ ✦ Rango: *" + role + "*",
        "╰〔 ⚡ 𝐒𝐘𝐒𝐓𝐄𝐌 〕⬣",
      ].join("\n"),
      ...(isSelf ? {} : { mentions: [target] }),
    });
  },
};
