import type { CommandContext } from "../../types/index.d.ts";
import {
  economyUser,
  saveEconomy,
  formatMoney,
} from "../../core/economyRuntime.ts";
import { positiveCoins, walletMove } from "../../core/economyAmounts.ts";
import { withEconomyTransaction, recordWorkerOperation } from "../../database/AuraDB.ts";
import { t } from "../../src/langs/index.ts";


export default {
  name: ["withdraw", "retirar", "with"],
  category: "economy",
  description: t("cmd_retira_monedas_de_tu_cuenta_de_75795884"),
  async run(ctx: CommandContext) {
    const raw=String(ctx.args?.[0]??"").toLowerCase();
    const id=ctx.msg.key?.id;
    if(!id||ctx.args.length!==1) return ctx.reply(t("cmd_ingresa_una_cantidad_valida_ej_38301c25"));
    const result=withEconomyTransaction(ctx.sender,()=>{
      const user=economyUser(ctx);
      const amount=raw==="all"||raw==="todo"?user.banco:positiveCoins(raw);
      if(!positiveCoins(amount)) return {status:"invalid" as const};
      const moved=walletMove(user.banco,user.bolsillo,amount);
      if(!moved) return {status:"balance" as const,balance:user.banco,amount};
      if(!recordWorkerOperation(ctx.from+":"+id,ctx.sender,"withdraw")) return {status:"duplicate" as const};
      user.banco=moved.source; user.bolsillo=moved.destination;
      user.coins=user.bolsillo; user.bank=user.banco;
      saveEconomy(ctx,ctx.sender,user);
      return {status:"ok" as const,user,amount};
    });
    if(result.status==="invalid") return ctx.reply(t("cmd_ingresa_una_cantidad_valida_ej_38301c25"));
    if(result.status==="duplicate") return ctx.reply("Esta operación ya fue registrada.");
    if(result.status==="balance") return ctx.reply(result.balance<result.amount?t("cmd_no_tienes_suficientes_fondos_t_0706f4e2",{value0:formatMoney(result.balance,ctx)}):"Saldo fuera de rango.");
    const {user,amount}=result;
    let text = t("cmd_text_d4f5beda");
    text += t("cmd_retiraste_value0_cartera_value_10c5c52a", { value0: formatMoney(amount, ctx), value1: formatMoney(user.bolsillo, ctx), value2: formatMoney(user.banco, ctx) });
    return ctx.reply({ text, mentions: [ctx.sender] });
  },
};
