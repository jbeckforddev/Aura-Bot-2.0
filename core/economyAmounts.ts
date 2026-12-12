// Strict parsing for wallet mutations: never accept partial numbers or unsafe integers.
export function positiveCoins(value:unknown):number {
  if(typeof value!=="string"&&typeof value!=="number") return 0;
  const text=String(value).trim();
  if(!/^[1-9]\d*$/.test(text)) return 0;
  const n=Number(text);
  return Number.isSafeInteger(n)?n:0;
}
export function validWalletAmount(value:number):boolean {
  return Number.isSafeInteger(value)&&value>=0;
}
export function walletMove(source:number,destination:number,amount:number) {
  if(!validWalletAmount(source)||!validWalletAmount(destination)||!positiveCoins(amount)) return null;
  if(source<amount||!validWalletAmount(destination+amount)) return null;
  return {source:source-amount,destination:destination+amount};
}
