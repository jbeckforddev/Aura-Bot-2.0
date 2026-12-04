import { runTestBye } from "../../core/groupGoodbyeCommands.ts";

export default {
  name: ["testbye", "testgoodbye", "testdespedida"],
  category: "group",
  description: "Muestra la despedida real guardada, sin alterar el grupo.",
  groupOnly: true,
  adminOnly: false,
  async run(ctx: Parameters<typeof runTestBye>[0]) {
    return runTestBye(ctx);
  },
};
