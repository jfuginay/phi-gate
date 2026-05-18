// Audit log — every prompt + completion hashed + retained
// HIPAA 164.312(b): implement hardware/software/procedural mechanisms to record
// and examine activity in systems containing ePHI.
//
// Format: append-only JSONL at AUDIT_DIR/audit-YYYY-MM-DD.jsonl
// Hashes are SHA-256 so you can prove a record existed without storing raw PHI.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AuditEntry } from './types.js';

const AUDIT_DIR = process.env.AUDIT_DIR || resolve(process.cwd(), 'audit');

if (!existsSync(AUDIT_DIR)) {
  mkdirSync(AUDIT_DIR, { recursive: true });
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function todayFile(): string {
  const date = new Date().toISOString().slice(0, 10);
  return resolve(AUDIT_DIR, `audit-${date}.jsonl`);
}

export function writeAuditEntry(entry: AuditEntry): void {
  try {
    appendFileSync(todayFile(), JSON.stringify(entry) + '\n', 'utf8');
  } catch (err) {
    // Audit failures must not block requests — log to stderr and continue
    console.error('[phi-gate] audit write error:', err);
  }
}

export function buildAuditEntry(
  partial: Omit<AuditEntry, 'promptHash' | 'completionHash'> & {
    promptText: string;
    completionText: string;
  }
): AuditEntry {
  const { promptText, completionText, ...rest } = partial;
  return {
    ...rest,
    promptHash: sha256(promptText),
    completionHash: sha256(completionText),
  };
}
