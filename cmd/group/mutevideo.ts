import type { CommandContext } from "../../types/index.d.ts";
import { runVideoMute } from "../../core/videoMuteCommand.ts";

export default {
  name: ["mutevideo", "silenciarvideo"],
  category: "group",
  description: "Silencia exclusivamente los videos de un usuario.",
  groupOnly: true,
  adminOnly: true,
  botAdmin: true,
  async run(ctx: CommandContext) {
    return runVideoMute(ctx, false);
  },
};
