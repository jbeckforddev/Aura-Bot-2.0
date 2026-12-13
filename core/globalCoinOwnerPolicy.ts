// The global database role is authoritative, including owners assigned via setrole.
export function canGrantGlobalCoins(globalOwnerRole:unknown):boolean {
  return globalOwnerRole===true;
}
// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
