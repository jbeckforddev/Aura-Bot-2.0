import { requestSubBotLink } from "../../connection/subbotManager.ts";
import { IS_SUBBOT_ONLINE } from "../../core/socketText.ts";
import { t } from "../../src/langs/index.ts";
import type { CommandContext } from "../../types/index.d.ts";

export default {
  name: ["code", "pairingcode", "vincularcode"],
  description: t("socketDescriptionCode"),
  category: "socket",
  cooldown: 60000,
  ownerOnly: false,

  async run({ args, sender, reply, usedPrefix }: CommandContext) {
    const requiresManualPhone = sender.endsWith("@lid");
    const senderPhone = sender.split("@")[0].split(":")[0].replace(/\D/g, "");
    const phoneNumber = String(
      args[0] || (requiresManualPhone ? "" : senderPhone),
    ).replace(/\D/g, "");
    const commandPrefix = usedPrefix ?? ".";
    if (!/^[1-9]\d{7,14}$/.test(phoneNumber)) {
      await reply({
        text: requiresManualPhone
          ? t("socketCodeLidPhone", {
              example: `${commandPrefix}code 50612345678`,
            })
          : t("socketCodePhoneMissing", {
              example: `${commandPrefix}code 50612345678`,
            }),
      });
      return;
    }

    const tagUser = sender.split("@")[0].split(":")[0];
    const pairingCodeText = t("socketCodeInstructions", { tagUser });
    const preparingCodeText = t("socketCodePreparing");
    const pairingMsg = `${preparingCodeText}\n\n${pairingCodeText}`;

    await reply({
      text: pairingMsg,
      mentions: [tagUser],
    });
    await requestSubBotLink({
      requester: sender,
      method: "code",
      phoneNumber,
      onPairingCode: async (code) => {
        await reply({ text: code });
      },
      onConnected: () =>
        void reply({
          text: IS_SUBBOT_ONLINE({ prefix: commandPrefix }),
        }),
      onPairingError: (error) =>
        void reply({
          text: t("socketCodeRejected", { error: error.message }),
        }),
      onPairingExpired: () =>
        void reply({
          text: t("socketCodeExpired"),
        }),
      onSessionClosed: (reason) => {
        if (reason === "loggedOut") {
          void reply({
            text: t("socketSubBotLoggedOut"),
          });
        } else {
          void reply({
            text: t("socketSubBotDisconnected", { reason }),
          });
        }
      },
    });
  },
};
