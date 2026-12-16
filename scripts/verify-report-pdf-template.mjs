#!/usr/bin/env node
/**
 * report-pdf-template:verify — static checks that the report PDF WhatsApp template
 * (scripts/wa-template-report-pdf.mjs) and its sender (supabase/functions/send-report-whatsapp)
 * stay in step, and that the template path is off until REPORT_PDF_TEMPLATE is set.
 * Hermetic: file reads only (the descriptor is read as text, never imported, because importing it
 * prints), no database, no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\r\n').join('\n');

let pass = 0;
const failures = [];
const check = (name, ok) => (ok ? pass++ : failures.push(name));

const desc = read('scripts/wa-template-report-pdf.mjs');
const fn = read('supabase/functions/send-report-whatsapp/index.ts');
const share = read('supabase/functions/_shared/wa-send.ts');
const mig = read('migrations/20261215120000_report_link_after_read.sql');

const bodyLines = [...desc.matchAll(/^\s+'(Macavation: your[^']*|Published[^']*)',?$/gm)].map((m) => m[1]);
const placeholders = new Set(bodyLines.join('\n').match(/\{\{\d\}\}/g) || []);
check('descriptor: name macavation_report_pdf, DOCUMENT header, UTILITY', /name: 'macavation_report_pdf'/.test(desc) && /format: 'DOCUMENT'/.test(desc) && /category: 'UTILITY'/.test(desc));
check('descriptor: body uses exactly {{1}}..{{3}}', placeholders.size === 3 && ['{{1}}', '{{2}}', '{{3}}'].every((p) => placeholders.has(p)));
check('descriptor: body neither starts nor ends with a placeholder (Meta rule)', bodyLines.length === 2 && !/^\{\{/.test(bodyLines[0]) && !/\}\}$/.test(bodyLines[bodyLines.length - 1]));
// Control Room refuses (before Meta) a body under 24 characters per placeholder - it refused the
// first 62-character wording on 16 Dec 2026.
check('descriptor: body has at least 24 characters per placeholder (Control Room/Meta rule)', bodyLines.join('\n').length >= 24 * placeholders.size);

const params = fn.match(/const params = \[([\s\S]*?)\]\.map\(sanitizeParam\)/);
check('sender: sends exactly three body parameters', !!params && params[1].split('\n').filter((l) => l.trim() && !l.trim().startsWith('//')).length === 3);
check('sender: header is a document with link + filename', /type: 'header', parameters: \[\{ type: 'document', document: \{ link: signedUrl, filename \} \}\]/.test(fn));
check('sender: rendered log text matches the descriptor wording', /Macavation: your \$\{params\[0\]\} for \$\{params\[1\]\} is attached as a PDF\.\\nPublished \$\{params\[2\]\}\. Tap the document above to open it\./.test(fn));
check('sender: template is off unless REPORT_PDF_TEMPLATE is set', /const REPORT_PDF_TEMPLATE = \(Deno\.env\.get\('REPORT_PDF_TEMPLATE'\) \?\? ''\)\.trim\(\);/.test(fn) && /if \(REPORT_PDF_TEMPLATE\) \{/.test(fn));
check('sender: a sent template ends that recipient (continue) before the text path', /if \(r\.ok\) \{[\s\S]{0,200}sent\+\+;\s*continue;/.test(fn));
check('sender: text fallback still sends type text', /type: 'text',\s*content: \{ text: messageText \}/.test(fn));
check('sender: template rows logged as message_kind template, text rows as text', /p_message_kind: 'template'/.test(fn) && /p_message_kind: 'text'/.test(fn));
check('sender: no "Sales & Production report" hard-coded into the message line', !/Macavation — \$\{periodLabel\} Sales & Production report/.test(fn));
check('wa-send: template type allows a document header', /type: 'document'; document: \{ link: string; filename\?: string \}/.test(share));
check('migration: View report lookup counts delivered / read', /get_latest_published_report_for_phone[\s\S]*WHERE d\.status IN \('sent', 'delivered', 'read'\)/.test(mig));
check('migration: broadcast already-sent check counts delivered / read', /period_report_already_sent[\s\S]*AND d\.status IN \('sent', 'delivered', 'read'\)/.test(mig));
check('migration: no bare status = \'sent\' left', !/d\.status = 'sent'/.test(mig));

if (failures.length) {
  console.error(`report-pdf-template:verify FAILED (${failures.length} problem(s), ${pass} passed)`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`report-pdf-template:verify PASS (${pass} checks)`);
