export type DateRange = {start:string; end:string; undated:number};
export type ChatRow = {source_row:number; sender_id:string; role:'user'|'assistant'; alias:string; content:string; created_at:string; type?:string; voice_transcript:boolean};
export type ChatPayload = {blob_type:'chat'; blob_data:{messages:ChatRow[]}; excluded_call_direction?:number};
export type Archive = {
  filename:string; entry:string; fingerprint:string; exportedAt:string; total:number; omitted:number; suggested:number; range:DateRange;
  people:Array<{id:string; label:string; count:number}>; rows:Array<Omit<ChatRow,'role'> & {speaker:number}>;
};
export type ProgressFile = {format:'shili-profile-checkpoint'; version:2; identity:unknown; entries:unknown[]; checksum:string};
export function dateRange(rows:Array<{created_at?:string}>):DateRange;
export function recentStart(end:string):string;
export function selectArchive(archive:Archive, scope:'recent'|'all', self:number):{payload:ChatPayload; names:string[]; range:DateRange; count:number};
export function openArchive(file:File, signal?:AbortSignal):Promise<Archive>;
export function readProgressFile(file:File):Promise<ProgressFile>;
