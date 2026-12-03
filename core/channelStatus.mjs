// Native 24-hour channel statuses; not ordinary newsletter posts.
// Protocol references: kazehayadev01/raidenx-baileys lib/Utils/newsletter-status.js
// and go.mau.fi/whatsmeow proto/waStatusAttributions (NEWSLETTER_STATUS = 9).
export function parseChannelTarget(input, from) {
  const value = input.trim();
  const explicit = /^--channel(?:\s+|$)|^--canal(?:\s+|$)/i.test(value);
  const rest = explicit ? value.replace(/^--(?:channel|canal)(?:\s+|$)/i, "").trim() : value;
  const match = rest.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const token = match?.[1] || "";
  const jid = token.match(/^\d+@newsletter$/i);
  const link = token.match(/^(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,})\/?(?:\?[^\s#]*)?$/i);
  if (jid) return { type: "jid", value: token.toLowerCase(), text: match?.[2]?.trim() || "" };
  if (link) return { type: "invite", value: link[1], text: match?.[2]?.trim() || "" };
  if (explicit) throw new Error("Indica un enlace de WhatsApp Channels o un ID @newsletter válido.");
  if (/^\d+@newsletter$/i.test(from)) return { type: "jid", value: from.toLowerCase(), text: value, direct: true };
  return null;
}

function channelRole(meta) {
  return String(meta?.viewer_metadata?.role || meta?.thread_metadata?.viewer_metadata?.role || meta?.role || "").toUpperCase();
}

export async function resolveChannel(ctx, target) {
  // Only a post originating in the destination channel is implicitly authorized.
  // Subscribers cannot publish posts there. External destinations require the
  // identity of this exact socket, not global owner/mod/bot-user flags.
  const direct = target.direct === true &&
    target.type === "jid" &&
    /^\d+@newsletter$/.test(ctx.from) &&
    ctx.from === target.value &&
    ctx.msg?.key?.remoteJid === ctx.from;
  if (!direct && ctx.msg?.key?.fromMe !== true) {
    throw new Error("Para publicar mediante enlace o ID, el comando debe enviarse desde la misma cuenta de WhatsApp de esta sesión del bot.");
  }
  const sock = ctx.sock;
  if (typeof sock.newsletterMetadata !== "function") throw new Error("Baileys no dispone de metadatos de canales.");
  const meta = await sock.newsletterMetadata(target.type, target.value);
  const jid = String(meta?.id || meta?.jid || "");
  if (!/^\d+@newsletter$/.test(jid) || (target.type === "jid" && jid !== target.value)) {
    throw new Error("No se pudo verificar el canal solicitado.");
  }
  let role = channelRole(meta);
  if (!role && target.type === "invite") {
    const details = await sock.newsletterMetadata("jid", jid);
    if (String(details?.id || details?.jid || "") !== jid) throw new Error("No se pudo verificar el canal por ID.");
    role = channelRole(details);
  }
  if (role !== "OWNER" && role !== "ADMIN") {
    throw new Error("La sesión actual debe ser administradora o propietaria del canal.");
  }
  return jid;
}


// Web MEX operation and response shape cross-checked against wappmeow:
// spec/mex/index.js; src/client/newsletter/admin.ts and parse.ts.
const STATUS_CAPABILITY_QUERY = "9801384413216421";
const STATUS_CAPABILITY = "CHANNEL_STATUS_PRODUCER";
function child(node,tag) {
  return Array.isArray(node?.content) ? node.content.find(n=>n?.tag===tag) : undefined;
}
export async function getChannelStatusCapability(sock,jid,deps) {
  if(typeof sock.query!=="function") throw new Error("No se puede consultar la capacidad de estados de canal.");
  try {
    const response=await sock.query({
      tag:"iq",attrs:{type:"get",to:"s.whatsapp.net",xmlns:"w:mex"},
      content:[{tag:"query",attrs:{query_id:STATUS_CAPABILITY_QUERY},content:deps.encodeJson({variables:{newsletter_id:jid}})}],
    },10000);
    const result=child(response,"result");
    if(!result?.content) return {state:"unknown"};
    const parsed=deps.decodeJson(result.content);
    if(parsed.errors?.length) return {state:"unknown"};
    const caps=parsed.data?.xwa2_newsletter_admin?.capabilities;
    if(!Array.isArray(caps)||!caps.every(c=>typeof c==="string")) return {state:"unknown"};
    return {state:caps.includes(STATUS_CAPABILITY)?"enabled":"disabled"};
  } catch {
    return {state:"unknown"};
  }
}
function serverStatusId(value) {
  const id=String(value??"");
  return /^\d+$/.test(id)&&Number(id)>=99&&Number(id)<=2147476647 ? id : null;
}
export async function fetchChannelStatuses(sock,jid) {
  const response=await sock.query({
    tag:"iq",attrs:{type:"get",to:"s.whatsapp.net",xmlns:"newsletter"},
    content:[{tag:"statuses",attrs:{type:"jid",jid,count:"20"}}],
  },10000);
  const list=child(response,"statuses");
  if(!list || (list.attrs?.jid && list.attrs.jid!==jid)) throw new Error("WhatsApp no devolvió una lista válida de estados.");
  return (Array.isArray(list.content)?list.content:[]).filter(n=>n?.tag==="status"&&!n.attrs?.edit)
    .map(n=>({id:n.attrs?.id,serverId:serverStatusId(n.attrs?.server_id)}));
}
export async function inspectChannelStatus(ctx,target,deps,messageId) {
  const jid=await resolveChannel(ctx,target);
  const capability=await getChannelStatusCapability(ctx.sock,jid,deps);
  let statuses=null;
  try { statuses=await fetchChannelStatuses(ctx.sock,jid); } catch {}
  const found=messageId&&statuses!==null ? statuses.some(s=>s.serverId&&(s.id===messageId||s.serverId===messageId)) : null;
  return {capability:capability.state,count:statuses?.length??null,found};
}
const CHANNEL_MEDIA_PATH = Object.freeze({image:"image",video:"video",audio:"audio"});
const NEWSLETTER_STATUS_ATTRIBUTION = 9;
function whatsappHost(host) {
  return typeof host === "string" && /^(?:[a-z0-9-]+\.)+whatsapp\.net$/i.test(host);
}
function validPath(path) {
  return typeof path === "string" && /^\/(?!\/)/.test(path) && !path.includes("\\") && !/[\r\n]/.test(path);
}
function channelMediaUrl(url, directPath, deps) {
  if (!url && validPath(directPath)) return "https://mmg.whatsapp.net" + directPath;
  const parsed = deps.parseUrl(url);
  if (parsed.protocol !== "https:" || !whatsappHost(parsed.hostname) || parsed.username || parsed.password || parsed.port) {
    throw new Error("URL multimedia de WhatsApp inválida.");
  }
  return parsed.href;
}
export async function uploadChannelMedia(sock, kind, buffer, deps) {
  const route = CHANNEL_MEDIA_PATH[kind];
  if (!route || !buffer?.length) throw new Error("Medio de canal no válido.");
  const sha = deps.hash(buffer);
  const token = sha.toString("base64url");
  const response = await sock.query({
    tag:"iq", attrs:{to:"s.whatsapp.net",type:"set",xmlns:"w:m"},
    content:[{tag:"media_conn",attrs:{}}],
  });
  const conn = Array.isArray(response?.content) && response.content.find(node=>node.tag==="media_conn");
  const auth = conn?.attrs?.auth;
  const hosts = Array.isArray(conn?.content) ? conn.content.filter(node=>node.tag==="host").map(node=>node.attrs?.hostname).filter(whatsappHost) : [];
  if (!auth || !hosts.length) throw new Error("WhatsApp no proporcionó un servidor multimedia válido.");
  let detail = "sin respuesta";
  for (const host of new Set(hosts)) {
    const url = "https://" + host + "/newsletter/newsletter-" + route + "/" + token +
      "?auth=" + encodeURIComponent(auth) + "&token=" + token;
    try {
      const res = await deps.fetch(url,{
        method:"POST",headers:{"Content-Type":"application/octet-stream",Origin:"https://web.whatsapp.com"},
        body:buffer,redirect:"error",signal:deps.timeout(30000),
      });
      if (!res.ok) { detail = "HTTP " + res.status; continue; }
      const data = await res.json();
      const directPath = data?.direct_path;
      if (!validPath(directPath)) { detail="CDN sin ruta válida"; continue; }
      if (directPath.startsWith("/o1/")) { detail="CDN devolvió ruta de chat normal"; continue; }
      const handle = data.handle ?? data.media_id ?? data.mediaId ?? data.fbid;
      if ((typeof handle !== "string" && typeof handle !== "number") || !String(handle).trim() || (typeof handle === "number" && !Number.isSafeInteger(handle))) { detail="CDN no devolvió un identificador multimedia válido (handle)"; continue; }
      const info = {mediaHandle:String(handle),url:channelMediaUrl(data.url,directPath,deps),directPath,fileSha256:sha,fileLength:buffer.length};
      if (validPath(data.thumbnail_direct_path)) info.thumbnailDirectPath=data.thumbnail_direct_path;
      if (typeof data.thumbnail_sha256==="string") info.thumbnailSha256=deps.decodeBase64(data.thumbnail_sha256);
      return info;
    } catch { detail="error de comunicación con CDN"; }
  }
  throw new Error("No se pudo subir el medio al CDN del canal: "+detail);
}
export async function downloadChannelMedia(source, media, deps) {
  if (!/^\d+@newsletter$/.test(source?.key?.remoteJid || "") || media?.mediaKey?.length) return deps.download(source);
  const url=channelMediaUrl(media?.url,media?.directPath,deps);
  const res=await deps.fetch(url,{headers:{Origin:"https://web.whatsapp.com"},redirect:"error",signal:deps.timeout(30000)});
  if (!res.ok) throw new Error("No se pudo descargar el medio del canal: HTTP "+res.status);
  const max=100*1024*1024;
  if (Number(res.headers?.get("content-length"))>max) throw new Error("El medio supera 100 MiB.");
  const chunks=[];let length=0;
  for await (const chunk of res.body) {
    length+=chunk.length;
    if(length>max) throw new Error("El medio supera 100 MiB.");
    chunks.push(chunk);
  }
  const buffer=deps.concat(chunks);
  if(media.fileSha256?.length && !deps.hash(buffer).equals(deps.concat([media.fileSha256]))) throw new Error("El medio del canal no coincide con su hash.");
  return buffer;
}
function statusContext() {
  return {statusAttributions:[{type:NEWSLETTER_STATUS_ATTRIBUTION}],featureEligibilities:{canBeReshared:true}};
}

// Native status stanzas use a CDN handle, not the URL or a normal post ID.
// Never fall back to tag "message": a normal post is not a channel status.
export async function createChannelStatusNode(sock,jid,payload,id,deps) {
  if(!/^\d+@newsletter$/.test(jid) || !id) throw new Error("Destino o identificador de estado inválido.");
  if(typeof deps?.encode!=="function") throw new Error("No se dispone del codificador de estados de canal.");
  if(payload.document || payload.sticker) throw new Error("Los estados de canal no admiten documentos ni stickers. Usa una imagen o un video.");
  const kind=Object.keys(CHANNEL_MEDIA_PATH).find(key=>payload[key]);
  if(!kind) {
    if(typeof payload.text!=="string" || !payload.text.trim()) throw new Error("El estado está vacío.");
    return {tag:"status",attrs:{id,to:jid,type:"text"},content:[{tag:"plaintext",attrs:{},content:deps.encode({extendedTextMessage:{text:payload.text,contextInfo:statusContext()}})}]};
  }
  const {mediaHandle,...info}=await uploadChannelMedia(sock,kind,payload[kind],deps);
  const {caption,mimetype,ptt,seconds,width,height,jpegThumbnail,gifPlayback}=payload;
  const media={...info,mimetype:mimetype||({image:"image/jpeg",video:"video/mp4",audio:"audio/ogg; codecs=opus"})[kind],contextInfo:statusContext()};
  if(caption&&kind!=="audio") media.caption=caption;
  if(["audio","video"].includes(kind)&&Number.isFinite(seconds)&&seconds>0) media.seconds=Math.ceil(seconds);
  if(kind==="audio") media.ptt=Boolean(ptt);
  if(kind==="image"||kind==="video"){
    if(Number.isFinite(width)&&width>0) media.width=width;
    if(Number.isFinite(height)&&height>0) media.height=height;
    if(jpegThumbnail?.length) media.jpegThumbnail=jpegThumbnail;
  }
  if(kind==="video") media.gifPlayback=Boolean(gifPlayback);
  const mediatype=kind==="video"&&gifPlayback?"gif":kind;
  return {tag:"status",attrs:{id,to:jid,type:"media",media_id:mediaHandle},content:[{tag:"plaintext",attrs:{mediatype},content:deps.encode({[kind+"Message"]:media})}]};
}

export async function buildChannelPayload(message, source, caption, deps) {
  const text = caption.trim();
  if (!message) {
    if (!text) throw new Error("Escribe un texto o responde a un mensaje multimedia.");
    return { text };
  }
  const media = message.imageMessage || message.videoMessage || message.ptvMessage || message.audioMessage || message.documentMessage || message.stickerMessage;
  if (!media) {
    const quoted = String(message.conversation || message.extendedTextMessage?.text || "").trim();
    if (!text && !quoted) throw new Error("El mensaje citado no contiene texto ni un medio compatible.");
    return { text: text || quoted };
  }
  if (message.stickerMessage || (message.documentMessage && !/^(image|video|audio)\//.test(media.mimetype || ""))) {
    throw new Error("Los estados de canal no admiten documentos ni stickers. Usa una imagen o un video.");
  }
  if (!source?.key?.id) throw new Error("No se pudo identificar el medio.");
  const buffer = deps.fetch ? await downloadChannelMedia(source, media, deps) : await deps.download(source);
  if (!buffer?.length) throw new Error("El medio descargado está vacío.");
  const mimetype = media.mimetype || undefined;
  const finalCaption = text || String(media.caption || "").trim();
  const visual = Object.fromEntries(["width", "height", "jpegThumbnail"].filter(key => media[key] != null).map(key => [key, media[key]]));
  const duration = Number(media.seconds) > 0 ? { seconds: Number(media.seconds) } : {};
  if (message.imageMessage || (message.documentMessage && mimetype?.startsWith("image/"))) {
    return { image: buffer, ...visual, ...(mimetype ? { mimetype } : {}), ...(finalCaption ? { caption: finalCaption } : {}) };
  }
  if (message.videoMessage || message.ptvMessage || (message.documentMessage && mimetype?.startsWith("video/"))) {
    return { video: buffer, ...visual, ...duration, ...(media.gifPlayback ? { gifPlayback: true } : {}), ...(mimetype ? { mimetype } : {}), ...(finalCaption ? { caption: finalCaption } : {}) };
  }
  if (message.audioMessage || (message.documentMessage && mimetype?.startsWith("audio/"))) {
    if (text) throw new Error("Los audios del canal no admiten texto adjunto; publica el texto por separado.");
    const audio = await deps.convert(buffer);
    if (!audio?.length) throw new Error("No se pudo convertir el audio.");
    return { audio, ...duration, mimetype: "audio/ogg; codecs=opus", ptt: true };
  }
  if (message.stickerMessage) {
    if (text) throw new Error("Los stickers del canal no admiten texto adjunto; publica el texto por separado.");
    return { sticker: buffer, ...visual, isAnimated: Boolean(media.isAnimated) };
  }
  return { document: buffer, mimetype: mimetype || "application/octet-stream", fileName: media.fileName || "archivo", ...(finalCaption ? { caption: finalCaption } : {}) };
}

export async function sendChannelWithAck(sock,jid,payload,id,clock={setTimeout,clearTimeout},deps) {
  if(typeof sock.sendNode!=="function" || !sock.ws || typeof sock.ws.on!=="function" || typeof sock.ws.off!=="function") {
    throw new Error("Baileys no permite enviar y confirmar estados de canal.");
  }
  const node=await createChannelStatusNode(sock,jid,payload,id,deps);
  let timer;
  let resolveAck;
  const ack=new Promise(resolve=>{resolveAck=resolve;});
  const listener=frame=>{
    if(frame?.tag!=="ack" || frame.attrs?.id!==id || frame.attrs.class!=="status") return;
    if(frame.attrs.from && frame.attrs.from!==jid) return;
    resolveAck(frame.attrs);
  };
  let echoId,echoTimer,resolveEcho;
  const echo=new Promise(resolve=>{resolveEcho=resolve;});
  const onStatus=frame=>{
    if(frame?.tag!=="status"||frame.attrs?.from!==jid||frame.attrs.id!==id) return;
    const value=serverStatusId(frame.attrs.server_id);
    if(value){echoId=value;resolveEcho(value);}
    // ACK only the correlated inbound status, not unrelated traffic.
    const attrs={id:frame.attrs.id,to:jid,class:"status"};
    if(frame.attrs.type) attrs.type=frame.attrs.type;
    void Promise.resolve(sock.sendNode({tag:"ack",attrs})).catch(()=>undefined);
  };
  sock.ws.on("CB:ack",listener);
  sock.ws.on("CB:status",onStatus);
  try {
    await sock.sendNode(node);
    timer=clock.setTimeout(()=>resolveAck(null),20000);
    const attrs=await ack;
    if(!attrs) throw new Error("WhatsApp no confirmó el estado temporal (ACK status). No se reenvió como publicación normal.");
    if(attrs.error||Number(attrs.application_error)>0) {
      const detail=attrs.application_error?" / "+attrs.application_error:"";
      const hint=["401","403","not-authorized","forbidden"].includes(String(attrs.error))?" Comprueba que el canal tenga habilitados los estados temporales.":"";
      throw new Error("WhatsApp rechazó el estado temporal: "+(attrs.error||"error de aplicación")+detail+hint);
    }
    let candidate=serverStatusId(attrs.server_id)||echoId;
    if(!candidate) {
      echoTimer=clock.setTimeout(()=>resolveEcho(null),8000);
      candidate=await echo;
    }
    // An ACK (even with a server id) is not proof that the state is stored.
    // Match the exact stanza id or the server id from its correlated ACK/echo.
    let readSucceeded=false;
    for(let attempt=0;attempt<3;attempt++){
      try {
        const statuses=await fetchChannelStatuses(sock,jid);
        readSucceeded=true;
        const found=statuses.find(s=>s.serverId&&(s.id===id||(candidate&&s.serverId===candidate)));
        if(found) return {serverId:found.serverId,messageId:id,verified:true};
      } catch {}
      candidate=candidate||echoId;
      if(attempt<2) await (deps.sleep ? deps.sleep(1200) : Promise.resolve());
    }
    throw new Error("ACK recibido, pero estado NO VERIFICADO: "+(readSucceeded?"no aparece en la lista de estados del canal":"no se pudo consultar la lista de estados")+"; ID de envío: "+id+". No se reenviará automáticamente.");
  } finally {
    if(timer!==undefined) clock.clearTimeout(timer);
    if(echoTimer!==undefined) clock.clearTimeout(echoTimer);
    sock.ws.off("CB:ack",listener);
    sock.ws.off("CB:status",onStatus);
  }
}

export async function publishChannelStatus(ctx, target, currentMessage, quotedMessage, quotedCtx, deps) {
  const jid = await resolveChannel(ctx, target);
  const capability=await getChannelStatusCapability(ctx.sock,jid,deps);
  if(capability.state==="disabled") throw new Error("Este canal no tiene CHANNEL_STATUS_PRODUCER habilitado por WhatsApp. Ser administrador no basta; el servidor puede descartar los estados.");
  if(capability.state==="unknown") throw new Error("No se pudo verificar CHANNEL_STATUS_PRODUCER en WhatsApp. No se enviará un estado sin comprobar esta capacidad.");
  const mediaKeys = ["imageMessage", "videoMessage", "ptvMessage", "audioMessage", "documentMessage", "stickerMessage"];
  const direct = mediaKeys.some(key => currentMessage?.[key]);
  const message = direct ? currentMessage : quotedMessage;
  const source = direct ? ctx.msg : quotedMessage ? {
    key: {
      remoteJid: quotedCtx?.remoteJid || ctx.from,
      id: quotedCtx?.stanzaId,
      participant: quotedCtx?.participant || undefined,
      fromMe: deps.isSelf(quotedCtx?.participant),
    },
    message: quotedMessage,
  } : undefined;
  const payload = await buildChannelPayload(message, source, target.text, deps);
  // A direct media caption contains the command itself. Never publish it.
  if (direct && !target.text && "caption" in payload) delete payload.caption;
  return sendChannelWithAck(ctx.sock, jid, payload, deps.newId(), deps.clock, deps);
}
