// node --experimental-test-module-mocks test/compress-stream.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { execFileSync } from "node:child_process";
import { createReadStream, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "aura-compress-"));
const source = join(dir, "source.mp4");
const previous = process.env.TMPDIR;
process.env.TMPDIR = dir;
try {
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
    "testsrc2=size=320x240:rate=10", "-t", "1", "-c:v", "libx264", "-crf", "0", source]);
  let broken = false;
  mock.module("baileys", {
    namedExports: {
      async *downloadContentFromMessage() {
        yield* createReadStream(source);
        if (broken) throw new Error("interrupted");
      },
    },
  });
  const { default: command } = await import("../cmd/utils/Compress.ts");
  for (const scenario of ["ok", "send failure", "interrupted"]) {
    broken = scenario === "interrupted";
    const replies = [];
    let sent;
    await command.run({
      msg: { message: { videoMessage: {} } }, args: [], from: "test",
      react: async () => {}, reply: async text => replies.push(text),
      sock: {
        async sendMessage(_, { video }) {
          await new Promise(resolve => setImmediate(resolve));
          sent = statSync(video.url).size;
          if (scenario === "send failure") throw new Error(scenario);
        },
      },
    });
    if (scenario === "ok") assert.deepEqual(replies, []);
    else assert.match(replies.join(), new RegExp(scenario));
    if (broken) assert.equal(sent, undefined);
    else assert.ok(sent > 0 && sent < statSync(source).size);
    assert.deepEqual(readdirSync(dir), ["source.mp4"]);
    console.log(scenario, sent);
  }
} finally {
  mock.restoreAll();
  if (previous === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previous;
  rmSync(dir, { recursive: true, force: true });
}
