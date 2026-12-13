import type { CommandContext } from "../../types/index.d.ts";
import { profileTarget, sendProfilePreview } from "../../core/profileConfig.ts";
import { t } from "../../src/langs/index.ts";
import { collectWorkerReward } from "../../core/workerAutoRewards.ts";


export default {
  name: ["profile", "perfil", "me"],
  description: t("cmd_muestra_el_perfil_global_d567848e"),
  category: "profile",
  async run(ctx: CommandContext) {
    const target = await profileTarget(ctx);
    if(target===ctx.sender)collectWorkerReward(ctx.sender,"hacker");
    return sendProfilePreview(ctx, target);
  },
};