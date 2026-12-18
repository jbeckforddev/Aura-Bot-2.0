import os from "os";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "node:url";

const configDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = fs.existsSync(path.join(configDir, "package.json"))
  ? configDir
  : path.dirname(configDir);

export function setupCustomTmp(): string {
  const customTmpDir =
    process.env.GLOBAL_CUSTOM_TMP || path.join(process.cwd(), "./cache");

  if (!fs.existsSync(customTmpDir)) {
    fs.mkdirSync(customTmpDir, { recursive: true });
  }

  process.env.TMPDIR = customTmpDir;
  process.env.TEMP = customTmpDir;
  process.env.TMP = customTmpDir;

  os.tmpdir = () => customTmpDir;

  return customTmpDir;
}

setupCustomTmp();

// Configuracion de las apis externas
export const DL_CONFIG = {
  alya: {
    BASE_URL: "https://api.alyacore.xyz/",
    API_KEY: ["AURA-BOT-JERIELB", "LuferOS"],
  },
  lempi: {
    BASE_URL: "https://api.lempi.lat/",
    API_KEY: "OBOE-AERETHIX",
  },
  deliriusApi: {
    BASE_URL: "https://api.delirius.online/",
    API_KEY: null,
  },
  faaApi: {
    BASE_URL: "https://api-faa.my.id/",
    API_KEY: null,
  },
  nekosApi: {
    BASE_URL: "https://nekos.best/api/v2",
    API_KEY: null,
  },
  evogbApi: {
    BASE_URL: "https://api.evogb.org",
    API_KEY: "evogb-4lhGsnmK",
  }
};
export const GAMES_CONFIG = {
  pokeApi:{
    BASE_URL: "https://pokeapi.co/api/v2",
    API_KEY: null,
  }
}


// Configuracion de fabrica de los bots
globalThis.DEFAULT_PREFIXES = [".", "#", "/", "!", "-", "%", "$"];
globalThis.CHANNEL_ID = "120363410945728976@newsletter"
globalThis.DEFAULT_BOT_NAME = "AURA REED";
globalThis.DEFAULT_BOT_VERSION = "2.0.0";
globalThis.DEFAULT_BOT_AUTHOR = "𝑷𝒐𝒘𝒆𝒓𝒆𝒅 𝑩𝒚: Jeriel B.";
globalThis.DEFAULT_BOT_DESCRIPTION = "";
globalThis.DEFAULT_BOT_OWNER = "𝐉𝐞𝐫𝐢𝐞𝐥 𝐁";

globalThis.DEFAULT_USER_ROLES = [
  // BrayanRK
  {
    lid: "249907738841305@lid",
    role: "coowner",
    jid: "573132801341@s.whatsapp.net",
  },
  {
    lid: "37031996583942@lid",
    role: "coowner",
    jid: "50672373785@s.whatsapp.net",
  },
  //Michigely-bam
  {
    lid: "207563673047206@lid",
    role: "coowner",
    jid: "380970121849@s.whatsapp.net",
  },
  // Sakura Chan
  {
    lid: "276772692222150@lid",
    role: "coowner",
    jid: "525538176300@s.whatsapp.net"
  },
  // Lufer
  {
    lid: "40763551416477@lid",
    role: "coowner",
    jid: null
  },
  // Segundo número de Sakura Chan (Co-Owner), identificado por .lid.
  {
    lid: "186608359854264@lid",
    role: "coowner",
    jid: "5215643778440@s.whatsapp.net",
  },
  // Identidad suprema: respaldo independiente del sistema normal de rangos.
  {
    lid: "5163322441896@lid",
    role: "owner",
    jid: null
  }
];

// Directorio de sesiones de bots
globalThis.mainBotSession = path.join(projectRoot, "sessions");
globalThis.subBotSession = path.join(projectRoot, "sessions", "subs");
globalThis.premBotSession = path.join(projectRoot, "sessions", "prem");
globalThis.DATA_BASE_DIR = path.join(projectRoot, "data");

globalThis.mainSocket = null;
