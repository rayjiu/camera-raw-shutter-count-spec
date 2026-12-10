#!/usr/bin/env node
/**
 * shutter-inspect.mjs — Zero-dependency binary EXIF/MakerNote shutter count reader.
 * Reads only the first 2 MB header slice of local RAW/JPEG files using DataView.
 * Specification & full WebAssembly edition: https://shutterverify.com
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_HEADER_BYTES = 2 * 1024 * 1024;
const WASM_HINT =
  'For full Canon .CR3 / deep RAW WASM decoding & lifespan grading: https://shutterverify.com';

const EDITING_SOFTWARE_RE =
  /lightroom|photoshop|capture one|darktable|rawtherapee|gimp|snapseed|affinity|luminar|pixelmator|photos\s+\d/i;

const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

/** Build 256-byte inverse LUT for Sony's mod-249 cubic substitution cipher. */
export function buildSonyDecryptLut() {
  const lut = new Uint8Array(256);
  for (let p = 0; p < 249; p++) {
    lut[(p * p * p) % 249] = p;
  }
  for (let p = 249; p < 256; p++) {
    lut[p] = p;
  }
  return lut;
}

const SONY_DECRYPT_LUT = buildSonyDecryptLut();

/** Decrypt Sony Tag 0x9050 payload in-place or into a new Uint8Array. */
export function decryptSony9050(encryptedBytes) {
  const out = new Uint8Array(encryptedBytes.length);
  for (let i = 0; i < encryptedBytes.length; i++) {
    out[i] = SONY_DECRYPT_LUT[encryptedBytes[i]];
  }
  return out;
}

/** Decrypt Pentax / Ricoh Tag 0x005D using MakerNote Date (0x0006) & Time (0x0007). */
export function decryptPentax005D(rawBytes, dateBytes, timeBytes) {
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const rawU32 = view.getUint32(0, false);
  if (!dateBytes || dateBytes.length < 4 || !timeBytes || timeBytes.length < 3) {
    return rawU32;
  }
  const dateU32 =
    ((dateBytes[0] << 24) | (dateBytes[1] << 16) | (dateBytes[2] << 8) | dateBytes[3]) >>> 0;
  const timeU32 = ((timeBytes[0] << 24) | (timeBytes[1] << 16) | (timeBytes[2] << 8)) >>> 0;
  return (~(rawU32 ^ dateU32 ^ timeU32)) >>> 0;
}

function readAscii(bytes, offset, length) {
  let end = Math.min(bytes.length, offset + length);
  let out = '';
  for (let i = offset; i < end; i++) {
    if (bytes[i] === 0) break;
    out += String.fromCharCode(bytes[i]);
  }
  return out.trim();
}

function readIfdEntries(view, bytes, tiffBase, ifdOffset, littleEndian) {
  const absIfd = tiffBase + ifdOffset;
  if (absIfd < 0 || absIfd + 2 > bytes.length) return new Map();
  const count = view.getUint16(absIfd, littleEndian);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    const entryPos = absIfd + 2 + i * 12;
    if (entryPos + 12 > bytes.length) break;
    const tag = view.getUint16(entryPos, littleEndian);
    const type = view.getUint16(entryPos + 2, littleEndian);
    const num = view.getUint32(entryPos + 4, littleEndian);
    const byteLen = (TYPE_SIZES[type] || 1) * num;
    let valueOffset = entryPos + 8;
    if (byteLen > 4) {
      valueOffset = tiffBase + view.getUint32(entryPos + 8, littleEndian);
    }
    if (valueOffset >= 0 && valueOffset + byteLen <= bytes.length) {
      entries.set(tag, { tag, type, count: num, offset: valueOffset, byteLen });
    }
  }
  return entries;
}

function readUintValue(view, entry, littleEndian) {
  if (!entry) return null;
  if (entry.type === 3 && entry.byteLen >= 2) return view.getUint16(entry.offset, littleEndian);
  if (entry.type === 4 && entry.byteLen >= 4) return view.getUint32(entry.offset, littleEndian);
  return null;
}

function findExifTiffInJpeg(view, bytes, startOffset = 0) {
  if (startOffset + 4 > bytes.length) return null;
  if (bytes[startOffset] !== 0xff || bytes[startOffset + 1] !== 0xd8) return null;
  let pos = startOffset + 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) break;
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (pos + 2 > bytes.length) break;
    const segLen = view.getUint16(pos, false);
    if (marker === 0xe1 && pos + 8 <= bytes.length) {
      if (readAscii(bytes, pos + 2, 6) === 'Exif') {
        return pos + 8;
      }
    }
    pos += segLen;
  }
  return null;
}

function getSony9050Offset(model) {
  const m = (model || '').toUpperCase();
  if (/^ILCE-9M3$/.test(m)) {
    return { offset: null, layout: 'electronic-only' };
  }
  if (/^(ILCE-7|ILCE-7M2|ILCE-7R|ILCE-7S|ILCE-6000|SLT-A99V)$/.test(m)) {
    return { offset: 0x0032, layout: 'Tag9050a' };
  }
  if (/^(ILCE-7M4|ILCE-7RM5|ILCE-6700|ILCE-7CM2|ILCE-7CR)$/.test(m)) {
    return { offset: 0x003a, layout: 'Tag9050d' };
  }
  return { offset: 0x003a, layout: 'Tag9050b/c' };
}

/** Inspect a raw photo header buffer (Uint8Array or Buffer). */
export function inspectBuffer(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 1. Canon CR3 (ISOBMFF: ftyp + crx )
  if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp' && readAscii(bytes, 8, 4) === 'crx') {
    return {
      status: 'requires-wasm-cr3',
      container: 'CR3 (ISOBMFF)',
      brand: 'Canon',
      message:
        'Canon .CR3 uses an ISOBMFF moov/uuid/CMT3 container; full decoding requires the WebAssembly parser.',
    };
  }

  // 2. Locate TIFF base (RAF -> embedded JPEG -> EXIF, JPEG -> EXIF, or direct TIFF)
  let container = 'TIFF/RAW';
  let tiffBase = null;

  if (bytes.length >= 92 && readAscii(bytes, 0, 16) === 'FUJIFILMCCD-RAW') {
    container = 'RAF';
    const jpegOffset = view.getUint32(84, false);
    tiffBase = findExifTiffInJpeg(view, bytes, jpegOffset);
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    container = 'JPEG';
    tiffBase = findExifTiffInJpeg(view, bytes, 0);
  } else if (
    bytes.length >= 8 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d))
  ) {
    tiffBase = 0;
  }

  if (tiffBase === null || tiffBase + 8 > bytes.length) {
    return { status: 'unsupported', container, message: 'No readable EXIF/TIFF header found.' };
  }

  const littleEndian = bytes[tiffBase] === 0x49 && bytes[tiffBase + 1] === 0x49;
  const magic = view.getUint16(tiffBase + 2, littleEndian);
  if (magic !== 42) {
    return { status: 'unsupported', container, message: 'Invalid TIFF magic number.' };
  }

  // Canon CR2 check (TIFF header + "CR\x02" at bytes 8..10)
  if (
    tiffBase === 0 &&
    bytes.length >= 11 &&
    bytes[8] === 0x43 &&
    bytes[9] === 0x52 &&
    bytes[10] === 0x02
  ) {
    container = 'CR2';
  }

  const ifd0Offset = view.getUint32(tiffBase + 4, littleEndian);
  const ifd0 = readIfdEntries(view, bytes, tiffBase, ifd0Offset, littleEndian);
  const make = ifd0.has(0x010f)
    ? readAscii(bytes, ifd0.get(0x010f).offset, ifd0.get(0x010f).byteLen)
    : '';
  const model = ifd0.has(0x0110)
    ? readAscii(bytes, ifd0.get(0x0110).offset, ifd0.get(0x0110).byteLen)
    : '';
  const software = ifd0.has(0x0131)
    ? readAscii(bytes, ifd0.get(0x0131).offset, ifd0.get(0x0131).byteLen)
    : '';

  if (container === 'CR2') {
    return {
      status: 'usb-ptp-required',
      container,
      make: make || 'Canon',
      model,
      message:
        'Canon .CR2 bodies do not store shutter counts inside photo files. Read NVRAM via USB PTP.',
    };
  }

  const exifPtr = readUintValue(view, ifd0.get(0x8769), littleEndian);
  if (exifPtr === null) {
    return { status: 'no-exif-ifd', container, make, model, message: 'ExifIFD (0x8769) not found.' };
  }

  const exifIfd = readIfdEntries(view, bytes, tiffBase, exifPtr, littleEndian);
  // Ricoh GR & Pentax .DNG files store their MakerNote inside IFD0 DNGPrivateData (0xC634)
  const makerNote = exifIfd.get(0x927c) || ifd0.get(0xc634);
  if (!makerNote) {
    const edited = EDITING_SOFTWARE_RE.test(software);
    return {
      status: edited ? 'makernote-stripped' : 'no-makernote',
      container,
      make,
      model,
      software,
      message: edited
        ? `MakerNote (0x927C) was stripped by editing software (${software}). Use an original camera file.`
        : 'MakerNote (0x927C) tag is absent from this file.',
    };
  }

  const mnOff = makerNote.offset;
  const mnSig = readAscii(bytes, mnOff, 10);

  // 3. Nikon Type 3 MakerNote ("Nikon\0" + 4-byte version + embedded TIFF at +10)
  if (mnSig === 'Nikon' && mnOff + 18 <= bytes.length) {
    const subBase = mnOff + 10;
    const subLE = bytes[subBase] === 0x49 && bytes[subBase + 1] === 0x49;
    const subIfdOff = view.getUint32(subBase + 4, subLE);
    const mnIfd = readIfdEntries(view, bytes, subBase, subIfdOff, subLE);
    const shutterCount = readUintValue(view, mnIfd.get(0x00a7), subLE);
    if (shutterCount !== null) {
      const electronicOnly = /Z\s*[89]\b/i.test(model);
      return {
        status: 'ok',
        brand: 'Nikon',
        container,
        make,
        model,
        tag: '0x00A7',
        shutterCount,
        note: electronicOnly
          ? 'Electronic-only flagship (no mechanical focal-plane shutter wear).'
          : undefined,
      };
    }
  }

  // 4. Fujifilm MakerNote ("FUJIFILM" + LE uint32 IFD offset at +8)
  if (readAscii(bytes, mnOff, 8) === 'FUJIFILM' && mnOff + 12 <= bytes.length) {
    const subIfdOff = view.getUint32(mnOff + 8, true);
    const mnIfd = readIfdEntries(view, bytes, mnOff, subIfdOff, true);
    const shutterCount = readUintValue(view, mnIfd.get(0x1438), true);
    if (shutterCount !== null) {
      return {
        status: 'ok',
        brand: 'Fujifilm',
        container,
        make,
        model,
        tag: '0x1438',
        shutterCount,
      };
    }
  }

  // 5. Pentax / Ricoh MakerNote ("PENTAX \0", "RICOH\0", or "AOC\0")
  const pentaxSig = readAscii(bytes, mnOff, 8);
  const ricohSig = readAscii(bytes, mnOff, 6);
  const aocSig = readAscii(bytes, mnOff, 4);
  if (pentaxSig === 'PENTAX' || ricohSig === 'RICOH' || aocSig === 'AOC') {
    let endianPos;
    let subBase;
    let subIfdOff;
    if (pentaxSig === 'PENTAX') {
      endianPos = mnOff + 8;
      subBase = mnOff;
      subIfdOff = 10;
    } else if (ricohSig === 'RICOH') {
      endianPos = mnOff + 6;
      subBase = mnOff;
      subIfdOff = 8;
    } else {
      endianPos = mnOff + 4;
      subBase = tiffBase;
      subIfdOff = mnOff + 6 - tiffBase;
    }
    const subLE = bytes[endianPos] === 0x49 && bytes[endianPos + 1] === 0x49;
    const mnIfd = readIfdEntries(view, bytes, subBase, subIfdOff, subLE);
    const e5d = mnIfd.get(0x005d);
    if (e5d && e5d.byteLen >= 4) {
      const raw5d = bytes.subarray(e5d.offset, e5d.offset + 4);
      const eDate = mnIfd.get(0x0006);
      const eTime = mnIfd.get(0x0007);
      const dateBytes = eDate ? bytes.subarray(eDate.offset, eDate.offset + eDate.byteLen) : null;
      const timeBytes = eTime ? bytes.subarray(eTime.offset, eTime.offset + eTime.byteLen) : null;
      const shutterCount = decryptPentax005D(raw5d, dateBytes, timeBytes);
      return {
        status: 'ok',
        brand: /RICOH/i.test(make) ? 'Ricoh' : 'Pentax',
        container,
        make,
        model,
        tag: '0x005D',
        shutterCount,
      };
    }
  }

  // 6. Sony MakerNote (raw IFD at mnOff for .ARW, or after 12-byte "SONY DSC " header)
  if (/SONY/i.test(make)) {
    const hasSonyHeader = readAscii(bytes, mnOff, 9) === 'SONY DSC';
    const sonyIfdOff = (hasSonyHeader ? mnOff + 12 : mnOff) - tiffBase;
    const mnIfd = readIfdEntries(view, bytes, tiffBase, sonyIfdOff, littleEndian);
    const tag9050 = mnIfd.get(0x9050);
    if (tag9050 && tag9050.byteLen >= 0x3e) {
      const decrypted = decryptSony9050(
        bytes.subarray(tag9050.offset, tag9050.offset + tag9050.byteLen)
      );
      const dView = new DataView(decrypted.buffer, decrypted.byteOffset, decrypted.byteLength);
      const { offset, layout } = getSony9050Offset(model);
      if (offset === null) {
        return {
          status: 'no-mechanical-shutter',
          brand: 'Sony',
          container,
          make,
          model,
          message: 'Global-shutter electronic-only body (no mechanical shutter counter).',
        };
      }
      if (offset + 4 <= decrypted.length) {
        const shutterCount = dView.getUint32(offset, true);
        return {
          status: 'ok',
          brand: 'Sony',
          container,
          make,
          model,
          tag: `0x9050 (${layout} @ 0x${offset.toString(16).padStart(4, '0')})`,
          shutterCount,
        };
      }
    }
  }

  return {
    status: 'not-found',
    container,
    make,
    model,
    message: 'MakerNote present, but no supported shutter count tag matched.',
  };
}

/** Read only the first 2 MB of a file from disk and inspect it. */
export function inspectFile(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const readLen = Math.min(stat.size, MAX_HEADER_BYTES);
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const n = fs.readSync(fd, buf, totalRead, readLen - totalRead, totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    return inspectBuffer(totalRead === readLen ? buf : buf.subarray(0, totalRead));
  } finally {
    fs.closeSync(fd);
  }
}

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
