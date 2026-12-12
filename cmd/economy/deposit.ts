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
  name: ["deposit", "d", "dep", "depositar"],
  category: "economy",
  description: t("cmd_deposita_monedas_en_el_banco_bad7e8ce"),
  async run(ctx: CommandContext) {
    const raw=String(ctx.args?.[0]??"").toLowerCase();
    const id=ctx.msg.key?.id;
    if(!id||ctx.args.length!==1) return ctx.reply(t("cmd_ingresa_una_cantidad_valida_ej_afffba3a"));
    const result=withEconomyTransaction(ctx.sender,()=>{
      const user=economyUser(ctx);
      const amount=raw==="all"||raw==="todo"?user.bolsillo:positiveCoins(raw);
      if(!positiveCoins(amount)) return {status:"invalid" as const};
      const moved=walletMove(user.bolsillo,user.banco,amount);
      if(!moved) return {status:"balance" as const,balance:user.bolsillo,amount};
      if(!recordWorkerOperation(ctx.from+":"+id,ctx.sender,"deposit")) return {status:"duplicate" as const};
      user.bolsillo=moved.source; user.banco=moved.destination;
      user.coins=user.bolsillo; user.bank=user.banco;
      saveEconomy(ctx,ctx.sender,user);
      return {status:"ok" as const,user,amount};
    });
    if(result.status==="invalid") return ctx.reply(t("cmd_ingresa_una_cantidad_valida_ej_afffba3a"));
    if(result.status==="duplicate") return ctx.reply("Esta operación ya fue registrada.");
    if(result.status==="balance") return ctx.reply(result.balance<result.amount?t("cmd_no_tienes_suficientes_monedas__a48d7762",{value0:formatMoney(result.balance,ctx)}):"Saldo fuera de rango.");
    const {user,amount}=result;
    let text = t("cmd_text_e49a35b9");
    text += t("cmd_depositaste_value0_nuevo_saldo_cf72182a", { value0: formatMoney(amount, ctx), value1: formatMoney(user.banco, ctx), value2: formatMoney(user.bolsillo, ctx) });
    return ctx.reply({ text, mentions: [ctx.sender] });
  },
};
