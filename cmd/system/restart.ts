import type { CommandContext } from "../../types/index.d.ts";
import { checkpointDb } from "../../database/AuraDB.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";

export default {
  name: ["restart", "reiniciar"],
  category: "system",
  description: t("cmd_reinicia_el_bot_de_forma_segur_8b8cdd80"),
  // Owners globales y Co-Owners pueden reiniciar el bot.\n  ownerOnly: false,

  async run(ctx: CommandContext) {
    // Defensa local: solo Owners globales y Co-Owners pueden reiniciar Aura Reed.
    // Moderadores, VIP, admins del grupo y dueños del socket quedan excluidos.
    if (ctx.isOwner !== true && ctx.isCoOwner !== true) {
      return ctx.reply("⛔ Solo los Owners globales y Co-Owners pueden reiniciar Aura Reed.");
    }

    const { reply, react } = ctx;
    await react("🔄").catch(() => undefined);

    await reply({
      text: t("cmd_value0_value1_el_bot_se_esta_r_414ac357", { value0: fytBold(t("cmd_aura_reed_95dcfb15")), value1: fytBold(t("cmd_sistema_restart_41ddd314")), value2: fytBold(t("cmd_system_29d43743")) }),
    });

    // Guardar la memoria RAM en la base de datos antes del reinicio.
    checkpointDb();

    // Pterodactyl detectará el código 1 y reiniciará el contenedor.
    setTimeout(() => {
      process.exit(1);
    }, 1500);
  },
};