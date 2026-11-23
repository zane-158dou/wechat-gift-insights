/** Operator utility. Issue only AFTER an actual order/payment has been independently verified. */
import {webcrypto} from 'node:crypto';
import {signLicense} from './server.mjs';
const [userId,daysRaw='30']=process.argv.slice(2),days=Number(daysRaw);
if(!userId||!/^[\w:.@-]{1,200}$/.test(userId)||!Number.isInteger(days)||days<1||days>366){console.error('Usage: WGI_LICENSE_SECRET=... node issue-license.mjs <authenticated-user-id> [days:1..366]');process.exit(2);}
const token=await signLicense({v:1,plan:'pro',sub:userId,exp:Math.floor(Date.now()/1000)+days*86400,jti:webcrypto.randomUUID()},process.env.WGI_LICENSE_SECRET,webcrypto);
console.log(token);
