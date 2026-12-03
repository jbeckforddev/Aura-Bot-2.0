// Channel publications are separate from WhatsApp group status messages.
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


const CHANNEL_MEDIA_PATH = Object.freeze({image:"image",video:"video",audio:"audio",sticker:"image",document:"document"});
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
      "?auth=" + encodeURIComponent(auth) + "&token=" + token +
      (kind==="image" || kind==="video" ? "&server_thumb_gen=1" : "");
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
      const info = {url:channelMediaUrl(data.url,directPath,deps),directPath,fileSha256:sha,fileLength:buffer.length};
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
export async function createChannelMediaNode(sock,jid,payload,id,deps) {
  const kind=Object.keys(CHANNEL_MEDIA_PATH).find(key=>payload[key]);
  if(!kind) return null;
  const info=await uploadChannelMedia(sock,kind,payload[kind],deps);
  const {caption,mimetype,fileName,ptt,seconds,width,height,jpegThumbnail,isAnimated,gifPlayback}=payload;
  const media={...info,mimetype:mimetype||({image:"image/jpeg",video:"video/mp4",audio:"audio/ogg; codecs=opus",sticker:"image/webp",document:"application/octet-stream"})[kind]};
  if(caption&&["image","video","document"].includes(kind)) media.caption=caption;
  if(kind==="document") media.fileName=fileName||"archivo";
  if(["audio","video"].includes(kind)&&Number.isFinite(seconds)&&seconds>0) media.seconds=Math.ceil(seconds);
  if(kind==="audio") media.ptt=Boolean(ptt);
  if(["image","video","sticker"].includes(kind)){
    if(Number.isFinite(width)&&width>0) media.width=width;
    if(Number.isFinite(height)&&height>0) media.height=height;
    if(jpegThumbnail?.length&&kind!=="sticker") media.jpegThumbnail=jpegThumbnail;
  }
  if(kind==="sticker") media.isAnimated=Boolean(isAnimated);
  if(kind==="video") media.gifPlayback=Boolean(gifPlayback);
  const mediatype=kind==="audio"&&ptt?"ptt":kind==="video"&&gifPlayback?"gif":kind;
  return {tag:"message",attrs:{id,to:jid,type:"media"},content:[{tag:"plaintext",attrs:{mediatype},content:deps.encode({[kind+"Message"]:media})}]};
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

export async function sendChannelWithAck(sock, jid, payload, id, clock = { setTimeout, clearTimeout }, deps) {
  const node = deps ? await createChannelMediaNode(sock, jid, payload, id, deps) : null;
  if (node && typeof sock.sendNode !== "function") throw new Error("Baileys no permite enviar el medio al canal.");
  if (!sock.ws || typeof sock.ws.on !== "function" || typeof sock.ws.off !== "function") {
    throw new Error("La sesión no permite comprobar la confirmación del canal.");
  }
  let timer;
  let resolveAck;
  const ack = new Promise(resolve => { resolveAck = resolve; });
  const listener = node => {
    if (node?.attrs?.id === id) resolveAck(node.attrs);
  };
  sock.ws.on("CB:ack", listener);
  try {
    if (node) {
      await sock.sendNode(node);
    } else {
      const sent = await sock.sendMessage(jid, payload, { messageId: id });
      if (sent?.key?.id !== id) throw new Error("No se pudo verificar el identificador de la publicación.");
    }
    timer = clock.setTimeout(() => resolveAck(null), 10000);
    const attrs = await ack;
    if (!attrs) throw new Error("WhatsApp no confirmó la publicación; revisa el canal antes de reintentar.");
    if (attrs.error) throw new Error(`WhatsApp rechazó la publicación: ${attrs.error} (${node ? node.content[0].attrs.mediatype + ", CDN de canal" : "texto"})`);
    return attrs.server_id || id;
  } finally {
    if (timer !== undefined) clock.clearTimeout(timer);
    sock.ws.off("CB:ack", listener);
  }
}

export async function publishChannelStatus(ctx, target, currentMessage, quotedMessage, quotedCtx, deps) {
  const jid = await resolveChannel(ctx, target);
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
  return sendChannelWithAck(ctx.sock, jid, payload, deps.newId(), deps.clock, deps.encode ? deps : undefined);
}
