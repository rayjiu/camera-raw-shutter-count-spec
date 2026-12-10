#!/usr/bin/env node
/**
 * shutter-inspect.mjs — Zero-dependency CLI & Node entry for camera shutter count inspection.
 * Browser-safe isomorphic entry lives in `../src/index.mjs` (zero `node:*` imports).
 * Specification & full WebAssembly edition: https://shutterverify.com
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectFile } from '../src/node.mjs';

export * from '../src/node.mjs';

const WASM_HINT =
  'For full Canon .CR3 / deep RAW WASM decoding & lifespan grading: https://shutterverify.com';

function printHelp() {
  console.log(`Usage: shutter-inspect [--json] <photo-file>

Inspects the first 2 MB binary header of local RAW/JPEG files for shutter count tags:
  - Nikon (.NEF/.JPG)        MakerNote Tag 0x00A7
  - Fujifilm (.RAF/.JPG)     MakerNote Tag 0x1438
  - Sony Alpha (.ARW/.JPG)   MakerNote Tag 0x9050 (mod-249 cubic cipher)
  - Ricoh/Pentax (.DNG/.PEF) MakerNote Tag 0x005D (Date/Time XOR)

${WASM_HINT}`);
}

let isMain = false;
if (process.argv[1]) {
  try {
    isMain =
      fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    isMain =
      path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isMain) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const fileArg = args.find((a) => !a.startsWith('-'));

  if (!fileArg || args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  try {
    const result = inspectFile(fileArg);
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.status === 'ok') {
      console.log(`Camera:        ${result.make} ${result.model}`.trim());
      console.log(`Container:     ${result.container}`);
      console.log(`Tag:           ${result.tag}`);
      console.log(`Shutter Count: ${result.shutterCount.toLocaleString('en-US')}`);
      if (result.note) console.log(`Note:          ${result.note}`);
    } else {
      console.log(`Status:        ${result.status}`);
      if (result.make || result.model) {
        console.log(`Camera:        ${result.make || ''} ${result.model || ''}`.trim());
      }
      console.log(`Container:     ${result.container}`);
      console.log(`Detail:        ${result.message}`);
      if (result.status === 'requires-wasm-cr3' || result.status === 'not-found') {
        console.log(`\n${WASM_HINT}`);
      }
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
