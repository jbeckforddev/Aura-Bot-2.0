import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { MockAgent, setGlobalDispatcher } from "undici";

const agent = new MockAgent();
agent.disableNetConnect();
setGlobalDispatcher(agent);
let started = 0,
  cancelled = 0;
globalThis.mockAudioFetch = async (url, { signal }) => {
  if (url.startsWith("https://www.youtube.com/watch?"))
    return new Response('<meta property="og:title" content="Demo">');
  if (++started === 1)
    return Response.json({
      status: true,
      data: { dl: "https://example.invalid/audio", size: 8192 },
    });
  return new Promise((_, reject) =>
    signal.addEventListener(
      "abort",
      () => {
        cancelled++;
        reject(signal.reason);
      },
      { once: true },
    ),
  );
};
const hooks = registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "undici" && ctx.parentURL?.endsWith("/YouTubeDL.test.ts"))
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const fetch=globalThis.mockAudioFetch",
      };
    return next(spec, ctx);
  },
});
try {
  const { default: download } = await import("../src/api/YouTubeDL.test.ts");
  const result = await download("https://www.youtube.com/watch?v=12345678901");
  assert.equal(result.data?.dl_url, "https://example.invalid/audio");
  assert(started > 1);
  assert.equal(cancelled, started - 1);
  console.log("OK YouTube", started, "proveedores,", cancelled, "cancelados");
} finally {
  hooks.deregister();
  await agent.close();
}
