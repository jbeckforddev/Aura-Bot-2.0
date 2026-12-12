// A wallet grant requires both the global owner registry and the live owner role.
// Socket owner lists, group permissions and self-granted DB roles are insufficient.
function identity(value:unknown):string {
  if(typeof value!=="string") return "";
  const match=value.trim().toLowerCase().match(/^(\d{5,25})(?::\d+)?@(s\.whatsapp\.net|lid)$/);
  return match ? match[1]+"@"+match[2] : "";
}
export function canGrantGlobalCoins(globalOwnerRole:unknown,senderIdentities:readonly unknown[],configuredRoles:unknown):boolean {
  if(globalOwnerRole!==true||!Array.isArray(configuredRoles)) return false;
  const ids=new Set(senderIdentities.map(identity).filter(Boolean));
  if(!ids.size) return false;
  return configuredRoles.some(record=>{
    if(!record||typeof record!=="object"||record.role!=="owner") return false;
    const jid=identity(record.jid),lid=identity(record.lid);
    return Boolean((jid&&ids.has(jid))||(lid&&ids.has(lid)));
  });
}
// Hecho por Lourtnyx Matterssmith [Lou-Nyx].
