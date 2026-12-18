import type { proto } from "baileys";
import type { CommandContext } from "../../types/index.d.ts";
import { jidNormalizedUser } from "baileys";
import { db } from "../../database/AuraDB.ts";
import { fytBold } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";
import {
  consumeOwnerRoleConfirmation,
  requestOwnerRoleConfirmation,
} from "../../core/ownerRoleConfirmation.ts";

const validRoles = ["user", "premium", "vip", "mod", "coowner", "owner"];
function auraRoleError(message: string): string {
  return `╭〔 ⚠️ ${fytBold("AURA REED")} 〕⬣
┃ ❌ ${fytBold("SIN PERMISOS")}
┃
┃ ${message}
╰〔 ⚡ ${fytBold("SYSTEM")} 〕⬣`;
}

function auraRoleConfirm(message: string): string {
  return `╭〔 🔐 ${fytBold("AURA REED")} 〕⬣
┃ ⚠️ ${fytBold("CONFIRMACIÓN DE SEGURIDAD")}
┃
┃ ${message}
╰〔 ⚡ ${fytBold("SYSTEM")} 〕⬣`;
}


function getTarget(ctx: CommandContext, candidateArgs: string[]): string | null {
  const message = ctx.msg?.message ?? {};
  const infos = Object.values(message)
    .map(
      (value) => (value as { contextInfo?: proto.IContextInfo })?.contextInfo,
    )
    .filter((info): info is proto.IContextInfo => Boolean(info));
  const target =
    infos.flatMap((info) => info.mentionedJid ?? [])[0] ??
    infos.find((info) => info.quotedMessage)?.participant;
  if (target) return jidNormalizedUser(target);

  for (const arg of candidateArgs) {
    const digits = String(arg || "").replace(/\D/g, "");
    if (digits.length >= 8 && digits.length <= 15) {
      return `${digits}@s.whatsapp.net`;
    }
  }
  return null;
}

export default {
  name: [
    "setuserrole",
    "setrole",
    "userrole",
    "rol",
    "addvip",
    "delvip",
    "addprem",
    "delprem",
  ],
  category: "system",
  description: t("cmd_asigna_un_rol_persistente_a_un_e93f423e"),
  ownerOnly: false,

  async run(ctx: CommandContext) {
    // Owners globales y Co-Owners pueden gestionar rangos.
    // Moderadores, VIP y administradores de grupo no tienen este permiso.
    const isGlobalOwner = ctx.isOwner === true;
    const isGlobalCoOwner = ctx.isCoOwner === true;
    const primaryOwnerLid = "5163322441896@lid";
    const roleContext = ctx as CommandContext & { senderLid?: string; rawSenderLid?: string };
    const isPrimaryOwner = [
      roleContext.senderLid,
      roleContext.rawSenderLid,
      ctx.sender,
    ].some((identity) => String(identity ?? "").trim().toLowerCase() === primaryOwnerLid);
    if (!isGlobalOwner && !isGlobalCoOwner) {
      return ctx.reply(auraRoleError("Solo los Owners globales y Co-Owners pueden modificar rangos."));
    }

    const invokedName = String(ctx.cmdName || "").toLowerCase();
    let role: string;
    let targetCandidateArgs: string[];

    if (["addvip", "addprem"].includes(invokedName)) {
      role = "premium";
      targetCandidateArgs = ctx.args ?? [];
    } else if (["delvip", "delprem"].includes(invokedName)) {
      role = "user";
      targetCandidateArgs = ctx.args ?? [];
    } else {
      const rawRole = String(ctx.args?.[0] ?? "").toLowerCase();
      role = rawRole === "vip" ? "premium" : rawRole;
      targetCandidateArgs = ctx.args?.slice(1) ?? [];
    }

    const target = getTarget(ctx, targetCandidateArgs);

    // El Owner principal es único: solo él puede asignar el rango Owner.
    if (role === "owner" && !isPrimaryOwner) {
      return ctx.reply(auraRoleError("Solo el Owner principal puede asignar el rango Owner."));
    }

    if (!validRoles.includes(role) || !target) {
      return ctx.reply(
        `Uso: ${ctx.usedPrefix ?? "."}setrole <user|premium|vip|mod|coowner|owner> @usuario/número\nO también: ${ctx.usedPrefix ?? "."}addvip @usuario / ${ctx.usedPrefix ?? "."}delvip @usuario`,
      );
    }

    const actor = String(ctx.sender ?? "").trim().toLowerCase();
    const actorLid = String(
      (ctx as CommandContext & { senderLid?: string; rawSenderLid?: string }).senderLid ??
      (ctx as CommandContext & { rawSenderLid?: string }).rawSenderLid ?? "",
    ).trim().toLowerCase();
    const confirmationActor = actorLid || actor;

    // La confirmación es de un solo uso, caduca y queda ligada al Owner y al objetivo.
    if (role === "owner") {
      if (String(targetCandidateArgs.at(-1) ?? "").toLowerCase() !== "confirmar") {
        requestOwnerRoleConfirmation(confirmationActor, target);
        return ctx.reply(
          auraRoleConfirm(
            "¿ESTÁS SEGURO DE DAR ACCESO COMPLETO A ESTE USUARIO?\n\n" +
            "Usa setrole owner solo si eres el propietario del bot. La seguridad es primero.\n" +
            "Para un alto rango sin acceso a terminal (r) ni eval, usa setrole coowner.\n" +
            "Para moderación, usa setrole mod. Para usuarios VIP, usa addvip, delvip o setrole vip.\n\n" +
            "Para confirmar dentro de 60 segundos, repite: " +
            (ctx.usedPrefix ?? ".") + "setrole owner @" + target.split("@")[0] + " confirmar"
          )
        );
      }
      if (!consumeOwnerRoleConfirmation(confirmationActor, target)) {
        return ctx.reply(
          auraRoleConfirm(
            "No hay una confirmación pendiente para este usuario o ya expiró. " +
            "Vuelve a ejecutar setrole owner para solicitar una nueva confirmación."
          )
        );
      }
      targetCandidateArgs = targetCandidateArgs.slice(0, -1);
    }

    if (target.trim().toLowerCase() === actor || (actorLid && target.trim().toLowerCase() === actorLid)) {
      return ctx.reply(auraRoleError("No puedes modificar tu propio rango. Solicita a otro Owner o Co-Owner que lo haga."));
    }

    const changed = db.setRole(target, role);
    if (changed === false) {
      return ctx.reply(auraRoleError("Este usuario tiene un rango protegido declarado en el código y no puede modificarse mediante setrole."));
    }
        const targetUser = db.getUser(target);
    const roleName = role === "coowner" ? "co-owner" : role === "premium" ? "VIP / Premium" : role;
    let text = t("cmd_value0_6d3379fd", { value0: fytBold(t("cmd_gestion_de_roles_c49fbdeb")) });
    text += t("cmd_value0_d3d0980d", { value0: fytBold(t("cmd_rol_actualizado_00d559ac")) });
    text += t("cmd_text_bdfd7fa0");
    text += t("cmd_usuario_value0_7461d5bc", { value0: target.split("@")[0] });
    text += t("cmd_rol_value0_0e8d4454", { value0: roleName });
    text += t("cmd_persistencia_value0_c9fdfc3f", { value0: targetUser.role === role ? "guardado en DB" : "pendiente" });
    text += t("cmd_system_96040c03");
    return ctx.reply({ text, mentions: [target] });
  },
};
