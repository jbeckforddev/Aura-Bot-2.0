import type { CommandContext } from "../../types/index.d.ts";
import { runVideoMute } from "../../core/videoMuteCommand.ts";

export default {
  name: ["unmutevideo", "desilenciarvideo"],
  category: "group",
  description: "Quita la restricción de videos de un usuario.",
  groupOnly: true,
  adminOnly: true,
  botAdmin: true,
  async run(ctx: CommandContext) {
    return runVideoMute(ctx, true);
  },
};
