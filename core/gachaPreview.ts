import type { GachaCharacter, GachaImageVariant } from "./gachaRuntime.ts";

export function variantDetails(character:GachaCharacter,image:GachaImageVariant,votes:number) {
  return {
    id:image.id,url:image.url,
    rarity:image.rarity??character.rarity,
    type:image.type??character.type,
    source:image.source??character.source??"Sin serie",
    value:(image.value??character.value)+votes*100,
  };
}
type VariantDetails=ReturnType<typeof variantDetails>;
type PreviewVariant=VariantDetails & {owner?:{legacy?:boolean}};
export function selectPreview<T extends PreviewVariant>(variants:readonly T[],id:number|null,randomIndex:(length:number)=>number):T|undefined {
  if(id===-1)return variants.find(v=>v.owner?.legacy);
  if(id!==null)return variants.find(v=>v.id===id);
  return variants.length?variants[randomIndex(variants.length)]:undefined;
}
export function variantLine(reference:VariantDetails,variant:VariantDetails,status:string,format:(value:number)=>string):string {
  const values=["#"+variant.id,variant.rarity];
  if(variant.value!==reference.value)values.push(format(variant.value));
  if(variant.type!==reference.type)values.push(variant.type);
  if(variant.source!==reference.source)values.push(variant.source);
  values.push(status);
  return values.join(" · ");
}
