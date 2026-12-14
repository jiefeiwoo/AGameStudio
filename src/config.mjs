import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../',import.meta.url));
let profile={};
try {
  profile=JSON.parse(readFileSync(path.join(root,'.studio-profile.json'),'utf8'));
} catch(error) {
  if(error.code!=='ENOENT') throw new Error('Cannot read .studio-profile.json: '+error.message);
}
if(!profile || typeof profile!=='object' || Array.isArray(profile) ||
  (profile.data!=null && typeof profile.data!=='string')) throw new Error('Invalid .studio-profile.json.');
export const data = path.resolve(root,process.env.STUDIO_DATA || profile.data || '.studio');
export const runtimeFile = path.join(data,'runtime.json');
export const workbuddyHome=typeof profile.workbuddyHome==='string'?profile.workbuddyHome:undefined;
export const preview = profile.preview===true;
export const port = Number(process.env.STUDIO_PORT || (profile.port ?? 3122));
export const origin = value => 'http://127.0.0.1:'+value;

export function checkEnvironment() {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24 or newer is required.');
  if (!Number.isInteger(port) || port<0 || port>65535) throw new Error('STUDIO_PORT must be between 0 and 65535.');
}
