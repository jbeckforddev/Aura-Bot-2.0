import { normalizeMessageContent, type proto } from "baileys";

// Read only actual structured response IDs, never visible button captions.
export function workerButtonCommand(message:proto.IMessage|null|undefined):string{
  const m=normalizeMessageContent(message);
  if(!m)return "";
  let id:unknown=m.buttonsResponseMessage?.selectedButtonId
    ||m.listResponseMessage?.singleSelectReply?.selectedRowId
    ||m.templateButtonReplyMessage?.selectedId;
  if(!id){
    const raw=m.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
    if(raw){try{const p=JSON.parse(raw);id=p?.id||p?.row_id||p?.selected_id;}catch{return "";}}
  }
  // Only route explicit worker action IDs; normal prefix, permissions and owner/rank guards still apply.
  return typeof id==="string"&&/^\S+worker\s+accion\s+(minero|hacker|recolector|explorador)\s+(contratar|nivel|velocidad|produccion|seguridad)\s+\d+\s+[a-f0-9]{20}$/i.test(id)?id:"";
}
