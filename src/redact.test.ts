// Basic smoke tests for the PHI redaction layer
import { redactText, redactMessages } from './redact.js';

const tests: Array<{ name: string; input: string; expectRedacted: boolean; expectMatch?: string }> = [
  { name: 'SSN', input: 'Patient SSN is 123-45-6789', expectRedacted: true, expectMatch: 'SSN' },
  { name: 'phone', input: 'Call (206) 555-1234 for info', expectRedacted: true, expectMatch: 'PHONE' },
  { name: 'email', input: 'Contact patient@clinic.com', expectRedacted: true, expectMatch: 'EMAIL' },
  { name: 'date', input: 'DOB: 04/12/1965', expectRedacted: true, expectMatch: 'DATE' },
  { name: 'IP', input: 'Device at 192.168.1.50', expectRedacted: true, expectMatch: 'IP' },
  { name: 'clean text', input: 'The patient has hypertension', expectRedacted: false },
];

let passed = 0;
let failed = 0;

for (const test of tests) {
  const result = redactText(test.input);
  const ok = result.redacted === test.expectRedacted;
  const matchOk = test.expectMatch
    ? result.matches.some(m => m.name === test.expectMatch)
    : true;

  if (ok && matchOk) {
    console.log(`  ✓ ${test.name}`);
    passed++;
  } else {
    console.log(`  ✗ ${test.name} — redacted=${result.redacted}, matches=${JSON.stringify(result.matches)}`);
    failed++;
  }
}

const msgResult = redactMessages([
  { role: 'user', content: 'SSN 123-45-6789, DOB 01/01/1980, call (206) 555-0100' },
  { role: 'system', content: 'You are a helpful assistant.' },
]);

const totalRedactions = msgResult.totalRedactions;
if (totalRedactions >= 3) {
  console.log(`  ✓ redactMessages (${totalRedactions} redactions)`);
  passed++;
} else {
  console.log(`  ✗ redactMessages — expected ≥3 redactions, got ${totalRedactions}`);
  failed++;
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
