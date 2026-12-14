// Agla version khud nikalta hai: public release repo ke latest tag + 1.
// Bada version chahiye (jaise 1.4.0) to package.json mein "version" badha do.
import { readFileSync, appendFileSync } from 'node:fs';
const REPO = 'ridhanbholakiya198-code/saaf'; // public repo jisme APK release hota hai
const parse = (v) => String(v || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0).concat(0, 0, 0).slice(0, 3);
const code = ([a, b, c]) => a * 10000 + b * 100 + c;

let next = parse(JSON.parse(readFileSync('package.json', 'utf8')).version);
const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'user-agent': 'saaf-build' } });
if (res.ok) {
  const [a, b, c] = parse((await res.json()).tag_name);
  if (code([a, b, c + 1]) > code(next)) next = [a, b, c + 1];
} else if (res.status !== 404) {
  throw new Error('GitHub release check fail: HTTP ' + res.status + ' (thodi der baad build dobara chalao)');
}
const name = next.join('.');
if (process.env.CM_ENV) appendFileSync(process.env.CM_ENV, `APP_VERSION=${name}\nAPP_CODE=${code(next)}\n`);
console.log(`\n>>> Is APK ka release tag: v${name}\n`);
