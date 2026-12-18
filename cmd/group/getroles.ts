import type { CommandContext } from "../../types/index.d.ts";

type RoleKey = "owner" | "coowner" | "mod" | "premium";

const ROLE_LABELS: Record<RoleKey, string> = {
  owner: "OWNER",
  coowner: "CO-OWNER",
  mod: "MODERADORES",
  premium: "VIP",
};

export default {
  name: ["getroles"],
  description: "Muestra los rangos asignados a los miembros del grupo.",
  category: "group",
  groupOnly: true,
  async run(ctx: CommandContext) {
    const metadata = ctx.groupMeta ??
      (typeof ctx.sock?.groupMetadata === "function"
        ? await ctx.sock.groupMetadata(ctx.from).catch(() => null)
        : null);
    const participants = Array.isArray(metadata?.participants)
      ? metadata.participants.filter((participant: any) => Boolean(participant?.id))
      : [];

    if (!participants.length) {
      return ctx.reply("╭〔 ⚠️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣\n┃ No fue posible obtener los miembros del grupo.\n╰━━━━━━━━━━━━⬣");
    }

    const grouped: Record<RoleKey, string[]> = {
      owner: [],
      coowner: [],
      mod: [],
      premium: [],
    };
    const mentions: string[] = [];

    for (const participant of participants) {
      const jid = String(participant.id);
      const roles = ctx.db.hasRoles(jid, ["owner", "coowner", "mod", "premium"]);
      const key: RoleKey | null = roles.owner
        ? "owner"
        : roles.coowner
          ? "coowner"
          : roles.mod
            ? "mod"
            : roles.premium
              ? "premium"
              : null;
      if (!key) continue;
      grouped[key].push("┃ • @" + jid.split("@")[0]);
      mentions.push(jid);
    }

    const sections = (Object.keys(ROLE_LABELS) as RoleKey[])
      .filter((key) => grouped[key].length > 0)
      .map((key) => [
        "┃ 𝐑𝐀𝐍𝐆𝐎 " + ROLE_LABELS[key] + " · " + grouped[key].length,
        ...grouped[key],
      ].join("\n"));

    const total = mentions.length;
    const body = sections.length
      ? sections.join("\n\n")
      : "┃ No hay rangos especiales asignados en este grupo.";

    return ctx.reply({
      text: [
        "╭〔 🛡️ 𝐀𝐔𝐑𝐀 𝐑𝐄𝐄𝐃 〕⬣",
        "┃ 𝐑𝐀𝐍𝐆𝐎𝐒 𝐃𝐄𝐋 𝐆𝐑𝐔𝐏𝐎",
        "╰━━━━━━━━━━━━⬣",
        "┃ 👥 Miembros: " + participants.length,
        "┃ 🛡️ Cuentas con rango: " + total,
        "",
        body,
        "",
        "╰〔 ⚡ 𝐒𝐘𝐒𝐓𝐄𝐌 〕⬣",
      ].join("\n"),
      mentions,
    });
  },
};
