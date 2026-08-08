import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '../..');
export const DATA_DIR = path.join(ROOT, 'data');
export const SHOTS_DIR = path.join(DATA_DIR, 'screenshots');
export const EVIDENCE_DIR = path.join(DATA_DIR, 'evidence');
export const WEB_DIST = path.join(ROOT, 'web', 'dist');
