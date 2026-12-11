import assert from "node:assert/strict";
import { test } from "node:test";
import { canManageMute, isVideoMessage, hasVideoMute, videoMuteDuration } from "../core/muteVideo.mjs";
test("Only WhatsApp group admins may manage mute", () => {
  assert.equal(canManageMute({isGroup:true,isAdmin:true}), true);
  assert.equal(canManageMute({isGroup:true,isAdmin:false,isOwner:true,isMod:true}), false);
  assert.equal(canManageMute({isGroup:false,isAdmin:true}), false);
});
test("Video detection excludes non-video and quoted video", () => {
  for (const msg of [{videoMessage:{}},{ptvMessage:{}},{viewOnceMessageV2:{message:{videoMessage:{}}}},{documentMessage:{mimetype:"video/mp4"}}]) assert.equal(isVideoMessage(msg), true);
  for (const msg of [{conversation:"hi"},{imageMessage:{}},{audioMessage:{}},{stickerMessage:{}},{documentMessage:{mimetype:"application/pdf"}},{extendedTextMessage:{contextInfo:{quotedMessage:{videoMessage:{}}}}}]) assert.equal(isVideoMessage(msg), false);
});
test("Expiry and identity remain scoped", () => {
  const state = {"123@lid": 200};
  assert.equal(hasVideoMute(state,["123:2@lid"],100),true);
  assert.equal(hasVideoMute(state,["123@lid"],200),false);
  assert.equal(hasVideoMute(state,["123@s.whatsapp.net"],100),false);
});
test("Duration validation", () => {
  assert.equal(videoMuteDuration([]).ms,3600000);
  assert.equal(videoMuteDuration(["10m"]).ms,600000);
  assert.equal(videoMuteDuration(["0m"]),null);
  assert.equal(videoMuteDuration(["bad"]),null);
});
