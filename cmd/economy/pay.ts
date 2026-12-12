import type { CommandContext } from "../../types/index.d.ts";
import {
  economyTarget,
  economyUser,
  saveEconomy,
  formatMoney,
} from "../../core/economyRuntime.ts";
import { getTargetJids } from "../../core/groupUtils.ts";
import { positiveCoins, walletMove } from "../../core/economyAmounts.ts";
import { withEconomyTransactions, sameEconomyAccount, recordWorkerOperation } from "../../database/AuraDB.ts";
import { t } from "../../src/langs/index.ts";


export default {
  name: ["transfer", "pagar", "pay"],
  category: "economy",
  description: t("cmd_transfiere_monedas_a_otro_usua_ba5e570f"),
  groupOnly: true,
  async run(ctx: CommandContext) {
    const args=ctx.args.filter(x=>!/^@\d{5,25}(?:@(?:lid|s\.whatsapp\.net))?$/.test(x));
    const amount=args.length===1?positiveCoins(args[0]):0;
    if(!amount||getTargetJids(ctx).length!==1) return ctx.reply(t("cmd_cantidad_invalida_ejemplo_pay__81b49938"));
    const target=await economyTarget(ctx);
    const id=ctx.msg.key?.id;
    if(!id||!/^\d+@(?:lid|s\.whatsapp\.net)$/.test(target)) return ctx.reply("Operación o destinatario inválido.");
    const result=withEconomyTransactions([ctx.sender,target],()=>{
      if(sameEconomyAccount(ctx.sender,target)) return {status:"self" as const};
      const sender=economyUser(ctx), receiver=economyUser(ctx,target);
      const moved=walletMove(sender.bolsillo,receiver.bolsillo,amount);
      if(!moved) return {status:"balance" as const,balance:sender.bolsillo};
      if(!recordWorkerOperation(ctx.from+":"+id,ctx.sender,"pay")) return {status:"duplicate" as const};
      saveEconomy(ctx,ctx.sender,{...sender,bolsillo:moved.source,coins:moved.source});
      saveEconomy(ctx,target,{...receiver,bolsillo:moved.destination,coins:moved.destination});
      return {status:"ok" as const};
    });
    if(result.status==="self") return ctx.reply(t("cmd_no_puedes_transferirte_dinero__2b1e4eac"));
    if(result.status==="duplicate") return ctx.reply("Esta transferencia ya fue registrada.");
    if(result.status==="balance") return ctx.reply(result.balance<amount?t("cmd_no_tienes_suficientes_monedas__2599d879",{value0:formatMoney(result.balance,ctx)}):"Saldo fuera de rango.");
    let text = t("cmd_text_dcc110c0");
    text += t("cmd_de_value0_para_value1_monto_va_a112e22e", { value0: ctx.sender.split("@")[0], value1: target.split("@")[0], value2: formatMoney(amount, ctx) });
    return ctx.reply({ text, mentions: [ctx.sender, target] });
  },
};
