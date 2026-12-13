import test from "node:test";
import assert from "node:assert/strict";
import { workerButtonCommand } from "../core/workerButtonCommand.ts";
const id=".worker accion recolector produccion 2 "+"a".repeat(20);
const native={interactiveResponseMessage:{body:{text:"💰 Herramientas"},nativeFlowResponseMessage:{paramsJson:JSON.stringify({id})}}};
test("worker action IDs survive wrapped native responses and take precedence over display text",()=>{
  assert.equal(workerButtonCommand({...native,conversation:"💰 Herramientas"}),id);
  assert.equal(workerButtonCommand({viewOnceMessage:{message:native}}),id);
  assert.equal(workerButtonCommand({ephemeralMessage:{message:native}}),id);
  assert.equal(workerButtonCommand({buttonsResponseMessage:{selectedButtonId:id}}),id);
});
test("labels, malformed JSON and unrelated actions cannot become worker purchases",()=>{
  assert.equal(workerButtonCommand({conversation:"💰 Herramientas"}),"");
  assert.equal(workerButtonCommand({interactiveResponseMessage:{nativeFlowResponseMessage:{paramsJson:"{"}}}),"");
  assert.equal(workerButtonCommand({interactiveResponseMessage:{nativeFlowResponseMessage:{paramsJson:JSON.stringify({id:"🛡️ Radar"})}}}),"");
  assert.equal(workerButtonCommand({buttonsResponseMessage:{selectedButtonId:".ping"}}),"");
});
