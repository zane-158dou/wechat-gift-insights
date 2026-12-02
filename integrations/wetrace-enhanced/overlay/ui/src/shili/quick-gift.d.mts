import type {ShiliAnalysis} from './engine.mjs';
import type {ModelAnalysis, ModelRequestInput} from './model-engine.mjs';

export const RECENT_DAYS: 7;
export const ROW_LIMIT: 16;
export const CHAR_LIMIT: 240;
export const CALL_LIMIT: 3;
export const OCCASIONS: {birthday:string; holiday:string; thanks:string; everyday:string; other:string};
export type Occasion = '' | keyof typeof OCCASIONS;
export type Side = 'self' | 'partner';
export type Portrait = {mode:'offline'; data:ShiliAnalysis} | {mode:'model'; data:ModelAnalysis};
export type GiftClue = {kind:'want'|'like'; label:string; quote:string};
export type GiftInput = {type:'manual'; wish:string} | {type:'portrait'|'recent'; confirmed:boolean; clue?:GiftClue};
export type GiftFields = {
  budget:string; owned:string; avoid:string; occasion:Occasion; occasionDetail:string;
  style:string; intent:string; arrival:string;
};
export type GiftPlan = {
  recipient:string; occasion:string; budget:number; style:string; intent:string; arrival:string|null;
  source:GiftInput['type']; label:string; quote:string; owned:string[]; avoid:string[]; expandedAvoid:string[]; allBlocked:boolean;
  ideas:Array<{title:string; reason:string}>;
};
export function portraitGiftClues(portrait:Portrait|undefined, side:Side):GiftClue[];
export function planQuickGift(form:GiftFields & {recipient:string; input:GiftInput}):GiftPlan;
export function recentGiftClues(payload:unknown, options:{
  peer:string; model:string; from:string; to:string; signal?:AbortSignal;
  request:(input:ModelRequestInput,signal?:AbortSignal)=>Promise<unknown>; onCall?:(n:number)=>void;
}):Promise<{clues:GiftClue[]; processed:number; message:string}>;
