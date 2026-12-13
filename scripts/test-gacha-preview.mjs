import test from "node:test";
import assert from "node:assert/strict";
import { variantDetails,selectPreview,variantLine,parsePreviewMode,carouselOrder } from "../core/gachaPreview.ts";
const character={id:"Miku Nakano",name:"Miku Nakano",rarity:"Mítico",type:"Support",source:"Gotoubun no Hanayome",value:4500,images:[]};
const cards=Array.from({length:10},(_,i)=>({...variantDetails(character,{id:21+i,url:"https://example.test/"+i},0),owner:i===0?{legacy:true}:undefined}));
test("random selects any ID; explicit and legacy selections remain exact",()=>{
  for(let i=0;i<cards.length;i++)assert.equal(selectPreview(cards,null,()=>i).id,21+i);
  assert.equal(selectPreview(cards,25,()=>0).id,25);
  assert.equal(selectPreview(cards,-1,()=>9).id,21);
  assert.equal(selectPreview(cards,100,()=>0),undefined);
});
test("rarity is always shown but common data is not repeated",()=>{
  assert.equal(variantLine(cards[0],cards[1],"Libre",String),"#22 · Mítico · Libre");
  const v=variantDetails(character,{id:25,url:"https://example.test/a",rarity:"Legendario",type:"Attack",source:"Otro",value:8000},0);
  assert.equal(variantLine(cards[0],v,"Ocupada",String),"#25 · Legendario · 8000 · Attack · Otro · Ocupada");
});
test("votes apply consistently to a variant's displayed value",()=>{
  assert.equal(variantDetails(character,{id:21,url:"https://example.test/a"},2).value,4700);
});

test("carousel is default; flags are removed before character lookup",()=>{
  assert.deepEqual(parsePreviewMode("Miku Nakano --carousel"),{query:"Miku Nakano",single:false,textOnly:false});
  assert.deepEqual(parsePreviewMode("Miku Nakano #25 --single"),{query:"Miku Nakano #25",single:true,textOnly:false});
  assert.equal(parsePreviewMode("Miku Nakano --text").textOnly,true);
});
test("all ten cards appear once, starting at the selected random ID",()=>{
  assert.deepEqual(carouselOrder(cards,29).map(c=>c.id),[29,30,21,22,23,24,25,26,27,28]);
});
