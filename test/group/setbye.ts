import { runSetBye } from "../../core/groupGoodbyeCommands.ts";

export default {
  name: ["setbye", "setgoodbye", "setdespedida"],
  category: "group",
  description: "Personaliza el mensaje de despedida.",
  groupOnly: true,
  adminOnly: true,
  async run(ctx: Parameters<typeof runSetBye>[0]) {
    return runSetBye(ctx);
  },
};
