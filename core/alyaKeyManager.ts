import { DL_CONFIG } from "../config.ts";

const ALYA_HOST = new URL(DL_CONFIG.alya.BASE_URL).hostname.toLowerCase();

export function getAlyaApiKeys(): string[] {
  const configuredValue = DL_CONFIG.alya.API_KEY;
  const configKeys = (Array.isArray(configuredValue) ? configuredValue : [configuredValue])
    .map((key) => String(key).trim())
    .filter(Boolean);
  const envPrimary = process.env.ALYA_API_KEY?.trim();
  const envAdditional = (process.env.ALYA_API_KEYS || "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  const orderedKeys = envPrimary
    ? [envPrimary, ...configKeys, ...envAdditional]
    : [...configKeys, ...envAdditional];
  return [...new Set(orderedKeys)];
}

function isAlyaUrl(value: string): boolean {
  try {
    return new URL(value).hostname.toLowerCase() === ALYA_HOST;
  } catch {
    return false;
  }
}

function isKeyFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:HTTP|status:?|respuesta)\s*(?:401|403|429)\b|invalid\s*(?:api\s*)?key|unauthori[sz]ed|forbidden|rate.?limit|quota.?exceeded|key.?expired|clave.{0,20}(?:inv[aá]lida|expirada|l[ií]mite)/i.test(message);
}

function isKeyFailurePayload(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  const message = [data.message, data.error, data.msg, data.detail]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
  return data.status === false && /invalid\s*(?:api\s*)?key|unauthori[sz]ed|forbidden|rate.?limit|quota.?exceeded|key.?expired|clave.{0,20}(?:inv[aá]lida|expirada|l[ií]mite)/i.test(message);
}

/**
 * Repite únicamente errores atribuibles a la API key. Los fallos de red,
 * errores 5xx y errores funcionales del endpoint se propagan sin ocultarlos.
 */
export async function withAlyaKeyFallback<T>(
  url: string | URL,
  operation: (keyedUrl: string) => Promise<T>,
): Promise<T> {
  const originalUrl = String(url);
  if (!isAlyaUrl(originalUrl)) return operation(originalUrl);

  const parsed = new URL(originalUrl);
  const parameter = parsed.searchParams.has("apikey") ? "apikey" : "key";
  const keys = getAlyaApiKeys();
  let lastError: unknown;

  for (let index = 0; index < keys.length; index++) {
    parsed.searchParams.set(parameter, keys[index]);
    try {
      const result = await operation(parsed.toString());
      if (isKeyFailurePayload(result)) {
        throw new Error("AlyaCore rechazó la API key o alcanzó su límite.");
      }
      return result;
    } catch (error) {
      lastError = error;
      if (!isKeyFailure(error) || index === keys.length - 1) throw error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error("No hay API keys de AlyaCore disponibles.");
}
