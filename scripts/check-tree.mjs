import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { encoding: 'utf8' });
const files = stdout.split('\0').filter(Boolean);
const blocked = /\.(?:csv|tsv|bmp|avif|jxl|psd|raw|cr2|png|jpe?g|webp|gif|ico|svgz?|heic|tiff?|woff2?|ttf|otf|ttc|eot|pdf|doc[xm]?|xls[xmb]?|ppt[xm]?|pages|numbers|keynote|od[tsp]|rtf|zip|gz|rar|7z|tar|pem|key|p12)$/i;
const patterns = [
  ['email', /[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b/i],
  ['private key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['token', /\b(?:gh[pousr]_[\w]{24,}|github_pat_[\w]{24,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|xox[baprs]-[\w-]{10,}|sk-[\w-]{20,}|ya29\.[\w-]{20,}|eyJ[\w-]{12,}\.eyJ[\w-]+\.[\w-]+)/],
  ['credential', /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|password)["']?\s*[:=]\s*["'][\w.+\/-]{12,}["']/i],
  ['personal phone', /(?:คุณ|นางสาว|นาย|นาง|Mr\.|Ms\.|Mrs\.)\s*[ก-๙A-Za-z]+[ :]+(?:โทร\.? *)?(?:0|\+66)(?:[- ]?\d){8,9}/i],
];
const allowed = 'https://npes.dnp.go.th/e-booking/parks';
const domain = new URL(allowed).hostname;
const booking = new RegExp(allowed.replaceAll('.', '\\.') + '(?=$|[\\s"\x27<>)]|[.,](?=\\s|$))', 'g');

function issue(file) {
  const info = lstatSync(file);
  if (!info.isFile()) return 'expected a regular file';
  if (info.size > 1_000_000) return 'over 1 MB';
  if (blocked.test(file) || /(^|\.)env($|[.-])/i.test(basename(file))) return 'file type';
  const bytes = readFileSync(file);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return 'invalid UTF-8'; }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return 'binary';
  if (file.toLowerCase().includes(domain) || text.replace(booking, '').toLowerCase().includes(domain)) {
    return 'unapproved booking address';
  }
  return patterns.find(([, pattern]) => pattern.test(file + '\n' + text))?.[0];
}
const problems = [];
for (const file of files) {
  const problem = issue(file);
  if (problem) problems.push(file + ' rejected for ' + problem);
}
if (problems.length) throw new Error(problems.join('\n'));
console.log('Checked ' + files.length + ' public files');
