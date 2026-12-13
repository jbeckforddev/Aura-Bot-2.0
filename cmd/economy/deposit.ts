import type { CommandContext } from "../../types/index.d.ts";
import {
  amountArg,
  economyUser,
  saveEconomy,
  formatMoney,
} from "../../core/economyRuntime.ts";
import { t } from "../../src/langs/index.ts";
import { withEconomyTransaction, recordWorkerOperation } from "../../database/AuraDB.ts";
import { settleWorkerRewardLocked } from "../../core/workerAutoRewards.ts";


export default {
  name: ["deposit", "d", "dep", "depositar"],
  category: "economy",
  description: t("cmd_deposita_monedas_en_el_banco_bad7e8ce"),
  async run(ctx: CommandContext) {
    const raw=String(ctx.args?.[0]??"").toLowerCase(),all=raw==="all"||raw==="todo";
    const result=withEconomyTransaction(ctx.sender,()=>{
      if(all){
        const id=ctx.msg.key?.id;
        if(!id||!recordWorkerOperation(ctx.from+":"+id,ctx.sender,"deposit-all"))return {kind:"duplicate" as const};
      }
      const collected=all?settleWorkerRewardLocked(ctx.sender,"minero",Date.now()):null;
      const user=collected?.user??economyUser(ctx);
      const amount=all?user.bolsillo:amountArg(raw);
      if(!Number.isSafeInteger(amount)||amount<=0)return {kind:"invalid" as const};
      if(user.bolsillo<amount)return {kind:"insufficient" as const,balance:user.bolsillo};
      const bank=user.banco+amount;
      if(!Number.isSafeInteger(bank)||bank<0)throw new Error("Saldo bancario fuera de rango.");
      user.bolsillo-=amount;user.coins=user.bolsillo;user.banco=bank;user.bank=bank;
      saveEconomy(ctx,ctx.sender,user);
      return {kind:"ok" as const,user,amount,miner:collected?.payout.coins??0};
    });
    if(result.kind==="duplicate")return;
    if(result.kind==="invalid")return ctx.reply(t("cmd_ingresa_una_cantidad_valida_ej_afffba3a"));
    if(result.kind==="insufficient")return ctx.reply(t("cmd_no_tienes_suficientes_monedas__a48d7762",{value0:formatMoney(result.balance,ctx)}));
    const {user,amount,miner}=result;
    let text = t("cmd_text_e49a35b9");
    if(miner>0)text+="┃ ⛏️ Minero: +"+formatMoney(miner,ctx)+" (incluido en el depósito)\n";
    text += t("cmd_depositaste_value0_nuevo_saldo_cf72182a", { value0: formatMoney(amount, ctx), value1: formatMoney(user.banco, ctx), value2: formatMoney(user.bolsillo, ctx) });
    return ctx.reply({ text, mentions: [ctx.sender] });
  },
};
