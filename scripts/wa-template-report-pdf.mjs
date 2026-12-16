/**
 * The `macavation_report_pdf` WhatsApp template definition — a repo-local DESCRIPTOR, not a Meta
 * template-creation payload. Same rules as scripts/wa-template-period-reports.mjs: no network call,
 * no environment variable, no credential. Whether Meta has approved it cannot be seen from this
 * checkout; a human submits it (Meta Business Manager / Control Room) and, once approved, turns it on
 * by setting the edge-function secret REPORT_PDF_TEMPLATE=macavation_report_pdf.
 *
 * Used by supabase/functions/send-report-whatsapp/index.ts (buildTemplateParts), which sends:
 *   header   DOCUMENT  the report PDF (a signed storage link, with its file name)
 *   body     {{1}} report name, e.g. "Director's report"
 *            {{2}} period, e.g. "Week of 7 Dec 2026" or "November 2026 (FYE 2027)"
 *            {{3}} published date, e.g. "15 Dec 2026"
 * The order and count of these parameters must match the approved template exactly.
 *
 * Why a document header: the report reaches anyone (an approved template is not bound by the
 * 24-hour window) and opens in one tap, with no link to expire and no portal role needed.
 */

export const TEMPLATE_REPORT_PDF = {
  name: 'macavation_report_pdf',
  language: 'en',
  category: 'UTILITY',
  header: { format: 'DOCUMENT' },
  body: [
    'Macavation: your {{1}} for {{2}} is attached as a PDF.',
    'Published {{3}}. Tap the document above to open it.',
  ].join('\n'),
  // Meta asks for sample values when the template is submitted.
  examples: {
    header_document: 'A sample PDF, e.g. Macavation_Directors_Report_2026-W50.pdf',
    body: ["Director's report", 'Week of 7 Dec 2026', '15 Dec 2026'],
  },
};

// ---- Printer — runs at module top level (nothing imports this file; tests read it as text). ----
{
  const t = TEMPLATE_REPORT_PDF;
  console.log('WhatsApp template definition (offline descriptor — not submitted, not verified against Meta):\n');
  console.log(`  name:     ${t.name}`);
  console.log(`  language: ${t.language}`);
  console.log(`  category: ${t.category}`);
  console.log(`  header:   ${t.header.format}`);
  console.log('\n  body:');
  for (const line of t.body.split('\n')) console.log(`    ${line}`);
  console.log('\n  sample values:');
  console.log(`    header: ${t.examples.header_document}`);
  t.examples.body.forEach((v, i) => console.log(`    {{${i + 1}}}: ${v}`));
  console.log('\nOnce Meta approves it, set the secret REPORT_PDF_TEMPLATE=macavation_report_pdf on the project.');
}
