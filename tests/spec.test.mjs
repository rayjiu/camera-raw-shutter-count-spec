import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSonyDecryptLut,
  decryptSony9050,
  decryptPentax005D,
  inspectBuffer,
} from '../bin/shutter-inspect.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

/** Helper: build a minimal Little-Endian TIFF buffer with IFD0 -> ExifIFD -> MakerNote. */
function buildSyntheticTiff({ make, model, software = '', makerNoteBytes }) {
  const chunks = [];
  let cursor = 8; // after TIFF header (II, 42, ifd0Offset)

  const ifd0Count = software ? 4 : 3;
  const ifd0Offset = cursor;
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  cursor += ifd0Size;

  const exifIfdOffset = cursor;
  const exifCount = makerNoteBytes ? 1 : 0;
  const exifIfdSize = 2 + exifCount * 12 + 4;
  cursor += exifIfdSize;

  const allocBytes = (buf) => {
    const off = cursor;
    chunks.push({ off, buf });
    cursor += buf.length;
    if (cursor % 2 !== 0) cursor += 1;
    return off;
  };

  const makeBuf = Buffer.from(make + '\0', 'ascii');
  const modelBuf = Buffer.from(model + '\0', 'ascii');
  const swBuf = software ? Buffer.from(software + '\0', 'ascii') : null;

  const makeOff = makeBuf.length > 4 ? allocBytes(makeBuf) : null;
  const modelOff = modelBuf.length > 4 ? allocBytes(modelBuf) : null;
  const swOff = swBuf && swBuf.length > 4 ? allocBytes(swBuf) : null;
  const mnOff = makerNoteBytes ? allocBytes(Buffer.from(makerNoteBytes)) : null;

  const out = Buffer.alloc(cursor);
  out.write('II', 0, 'ascii');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(ifd0Offset, 4);

  const writeEntry = (pos, tag, type, count, valOrOff, inlineBuf) => {
    out.writeUInt16LE(tag, pos);
    out.writeUInt16LE(type, pos + 2);
    out.writeUInt32LE(count, pos + 4);
    if (inlineBuf && inlineBuf.length <= 4) {
      inlineBuf.copy(out, pos + 8);
    } else {
      out.writeUInt32LE(valOrOff, pos + 8);
    }
  };

  let p = ifd0Offset;
  out.writeUInt16LE(ifd0Count, p);
  p += 2;
  writeEntry(p, 0x010f, 2, makeBuf.length, makeOff ?? 0, makeBuf);
  p += 12;
  writeEntry(p, 0x0110, 2, modelBuf.length, modelOff ?? 0, modelBuf);
  p += 12;
  if (swBuf) {
    writeEntry(p, 0x0131, 2, swBuf.length, swOff ?? 0, swBuf);
    p += 12;
  }
  writeEntry(p, 0x8769, 4, 1, exifIfdOffset);

  let ep = exifIfdOffset;
  out.writeUInt16LE(exifCount, ep);
  ep += 2;
  if (makerNoteBytes) {
    writeEntry(ep, 0x927c, 7, makerNoteBytes.length, mnOff);
  }

  for (const { off, buf } of chunks) {
    buf.copy(out, off);
  }
  return { buffer: out, makerNoteOffset: mnOff };
}

/** Helper: wrap a TIFF buffer inside a minimal JPEG APP1 Exif container. */
function wrapTiffInJpeg(tiffBuf) {
  const exifHeader = Buffer.from('Exif\0\0', 'ascii');
  const segLen = 2 + exifHeader.length + tiffBuf.length;
  const out = Buffer.alloc(2 + 2 + segLen + 2);
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = 0xe1;
  out.writeUInt16BE(segLen, 4);
  exifHeader.copy(out, 6);
  tiffBuf.copy(out, 6 + exifHeader.length);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

/** Helper: forward-encrypt bytes with Sony's mod-249 cubic cipher. */
function encryptSony9050(plain) {
  const out = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) {
    const p = plain[i];
    out[i] = p < 249 ? (p * p * p) % 249 : p;
  }
  return out;
}

test('Sony mod-249 cubic cipher LUT is a full 256-byte bijection', () => {
  const lut = buildSonyDecryptLut();
  for (let p = 0; p < 256; p++) {
    const c = p < 249 ? (p * p * p) % 249 : p;
    assert.equal(lut[c], p, `Inverse mismatch for plaintext byte ${p}`);
  }
});

test('Parses Nikon Type 3 MakerNote Tag 0x00A7 from .NEF and .JPG', () => {
  const mn = Buffer.alloc(40);
  mn.write('Nikon\0', 0, 'ascii');
  mn.set([0x02, 0x10, 0x00, 0x00], 6);
  // Embedded TIFF at +10
  mn.write('II', 10, 'ascii');
  mn.writeUInt16LE(42, 12);
  mn.writeUInt32LE(8, 14);
  // Sub-IFD at +18 (1 entry: 0x00A7 = 42819)
  mn.writeUInt16LE(1, 18);
  mn.writeUInt16LE(0x00a7, 20);
  mn.writeUInt16LE(4, 22);
  mn.writeUInt32LE(1, 24);
  mn.writeUInt32LE(42819, 28);

  const { buffer: nef } = buildSyntheticTiff({
    make: 'NIKON CORPORATION',
    model: 'NIKON Z 6_2',
    makerNoteBytes: mn,
  });

  const nefRes = inspectBuffer(nef);
  assert.equal(nefRes.status, 'ok');
  assert.equal(nefRes.brand, 'Nikon');
  assert.equal(nefRes.tag, '0x00A7');
  assert.equal(nefRes.shutterCount, 42819);

  const jpgRes = inspectBuffer(wrapTiffInJpeg(nef));
  assert.equal(jpgRes.status, 'ok');
  assert.equal(jpgRes.container, 'JPEG');
  assert.equal(jpgRes.shutterCount, 42819);
});

test('Parses Fujifilm .RAF header (offset @ byte 84) -> MakerNote Tag 0x1438', () => {
  const mn = Buffer.alloc(32);
  mn.write('FUJIFILM', 0, 'ascii');
  mn.writeUInt32LE(12, 8);
  mn.writeUInt16LE(1, 12);
  mn.writeUInt16LE(0x1438, 14);
  mn.writeUInt16LE(4, 16);
  mn.writeUInt32LE(1, 18);
  mn.writeUInt32LE(18420, 22);

  const { buffer: tiff } = buildSyntheticTiff({
    make: 'FUJIFILM',
    model: 'X-T5',
    makerNoteBytes: mn,
  });
  const embeddedJpeg = wrapTiffInJpeg(tiff);

  const jpegOffset = 128;
  const raf = Buffer.alloc(jpegOffset + embeddedJpeg.length);
  raf.write('FUJIFILMCCD-RAW ', 0, 'ascii');
  raf.writeUInt32BE(jpegOffset, 84);
  raf.writeUInt32BE(embeddedJpeg.length, 88);
  embeddedJpeg.copy(raf, jpegOffset);

  const res = inspectBuffer(raf);
  assert.equal(res.status, 'ok');
  assert.equal(res.brand, 'Fujifilm');
  assert.equal(res.container, 'RAF');
  assert.equal(res.tag, '0x1438');
  assert.equal(res.shutterCount, 18420);
});

test('Parses Sony .ARW Tag 0x9050 across Tag9050a, Tag9050b, and Tag9050d offsets', () => {
  const cases = [
    { model: 'ILCE-7M2', offset: 0x0032, expected: 15230 },
    { model: 'ILCE-7M3', offset: 0x003a, expected: 87412 },
    { model: 'ILCE-7M4', offset: 0x003a, expected: 16906 },
  ];

  for (const { model, offset, expected } of cases) {
    const plain9050 = new Uint8Array(0x80);
    new DataView(plain9050.buffer).setUint32(offset, expected, true);
    const enc9050 = encryptSony9050(plain9050);

    // Sony MakerNote IFD: 2B count + 12B entry + 4B next = 18B, followed by encrypted 0x9050 payload
    const mnPlaceholder = Buffer.alloc(18 + enc9050.length);
    const { buffer: arw, makerNoteOffset } = buildSyntheticTiff({
      make: 'SONY',
      model,
      makerNoteBytes: mnPlaceholder,
    });

    // Patch Sony MakerNote IFD with absolute offset relative to outer TIFF header (0)
    arw.writeUInt16LE(1, makerNoteOffset);
    arw.writeUInt16LE(0x9050, makerNoteOffset + 2);
    arw.writeUInt16LE(7, makerNoteOffset + 4);
    arw.writeUInt32LE(enc9050.length, makerNoteOffset + 6);
    arw.writeUInt32LE(makerNoteOffset + 18, makerNoteOffset + 10);
    Buffer.from(enc9050).copy(arw, makerNoteOffset + 18);

    const res = inspectBuffer(arw);
    assert.equal(res.status, 'ok', `Failed for ${model}`);
    assert.equal(res.brand, 'Sony');
    assert.equal(res.shutterCount, expected);
  }
});

test('Parses Pentax / Ricoh MakerNote Tag 0x005D with bitwise-NOT Date/Time XOR decryption', () => {
  const expectedCount = 6391;
  const dateBytes = new Uint8Array([0x07, 0xea, 0x0c, 0x0a]); // 2026-12-10
  const timeBytes = new Uint8Array([0x0e, 0x1e, 0x2d]); // 14:30:45
  const dateU32 =
    ((dateBytes[0] << 24) | (dateBytes[1] << 16) | (dateBytes[2] << 8) | dateBytes[3]) >>> 0;
  const timeU32 = ((timeBytes[0] << 24) | (timeBytes[1] << 16) | (timeBytes[2] << 8)) >>> 0;
  const encU32 = (~(expectedCount ^ dateU32 ^ timeU32)) >>> 0;
  const encBytes = Buffer.alloc(4);
  encBytes.writeUInt32BE(encU32, 0);

  assert.equal(decryptPentax005D(encBytes, dateBytes, timeBytes), expectedCount);

  // Build "PENTAX \0" + "MM" + 3-entry BE IFD (0x0006, 0x0007, 0x005D)
  const mn = Buffer.alloc(64);
  mn.write('PENTAX \0', 0, 'ascii');
  mn.write('MM', 8, 'ascii');
  mn.writeUInt16BE(3, 10);
  mn.writeUInt16BE(0x0006, 12);
  mn.writeUInt16BE(7, 14);
  mn.writeUInt32BE(4, 16);
  Buffer.from(dateBytes).copy(mn, 20);
  mn.writeUInt16BE(0x0007, 24);
  mn.writeUInt16BE(7, 26);
  mn.writeUInt32BE(3, 28);
  Buffer.from(timeBytes).copy(mn, 32);
  mn.writeUInt16BE(0x005d, 36);
  mn.writeUInt16BE(7, 38);
  mn.writeUInt32BE(4, 40);
  encBytes.copy(mn, 44);

  const { buffer: pef } = buildSyntheticTiff({
    make: 'RICOH IMAGING COMPANY, LTD.',
    model: 'PENTAX K-3 Mark III',
    makerNoteBytes: mn,
  });

  const res = inspectBuffer(pef);
  assert.equal(res.status, 'ok');
  assert.equal(res.tag, '0x005D');
  assert.equal(res.shutterCount, expectedCount);

  // Also test Ricoh GR III .DNG ("RICOH\0" + "II" + LE IFD at +8)
  const ricohMn = Buffer.alloc(64);
  ricohMn.write('RICOH\0', 0, 'ascii');
  ricohMn.write('II', 6, 'ascii');
  ricohMn.writeUInt16LE(3, 8);
  ricohMn.writeUInt16LE(0x0006, 10);
  ricohMn.writeUInt16LE(7, 12);
  ricohMn.writeUInt32LE(4, 14);
  Buffer.from(dateBytes).copy(ricohMn, 18);
  ricohMn.writeUInt16LE(0x0007, 22);
  ricohMn.writeUInt16LE(7, 24);
  ricohMn.writeUInt32LE(3, 26);
  Buffer.from(timeBytes).copy(ricohMn, 30);
  ricohMn.writeUInt16LE(0x005d, 34);
  ricohMn.writeUInt16LE(7, 36);
  ricohMn.writeUInt32LE(4, 38);
  encBytes.copy(ricohMn, 42);

  const { buffer: gr3 } = buildSyntheticTiff({
    make: 'RICOH IMAGING COMPANY, LTD.',
    model: 'RICOH GR III',
    makerNoteBytes: ricohMn,
  });
  const gr3Res = inspectBuffer(gr3);
  assert.equal(gr3Res.status, 'ok');
  assert.equal(gr3Res.brand, 'Ricoh');
  assert.equal(gr3Res.shutterCount, expectedCount);
});

test('Detects Canon .CR3, Canon .CR2, and Lightroom-stripped MakerNotes', () => {
  const cr3 = Buffer.alloc(24);
  cr3.writeUInt32BE(24, 0);
  cr3.write('ftypcrx ', 4, 'ascii');
  assert.equal(inspectBuffer(cr3).status, 'requires-wasm-cr3');

  // CR2 magic bytes ("CR\x02") at offset 8..10 inside TIFF header
  const cr2Buf = Buffer.alloc(16);
  cr2Buf.write('II', 0, 'ascii');
  cr2Buf.writeUInt16LE(42, 2);
  cr2Buf.writeUInt32LE(16, 4);
  cr2Buf.set([0x43, 0x52, 0x02, 0x00], 8);
  assert.equal(inspectBuffer(cr2Buf).status, 'usb-ptp-required');

  const { buffer: editedTiff } = buildSyntheticTiff({
    make: 'SONY',
    model: 'ILCE-7M4',
    software: 'Adobe Photoshop Lightroom Classic 13.0',
    makerNoteBytes: null,
  });
  const strippedRes = inspectBuffer(wrapTiffInJpeg(editedTiff));
  assert.equal(strippedRes.status, 'makernote-stripped');
});

test('Validates data/camera-shutter-ratings.json strict hardware-only schema', () => {
  const jsonPath = path.join(REPO_ROOT, 'data', 'camera-shutter-ratings.json');
  const raw = fs.readFileSync(jsonPath, 'utf8');
  const cameras = JSON.parse(raw);

  assert.ok(Array.isArray(cameras), 'Dataset must be a JSON array');
  assert.ok(cameras.length >= 55, `Expected at least 55 models, got ${cameras.length}`);

  const allowedKeys = [
    'brand',
    'embedsShutterCountInFile',
    'exifModelAliases',
    'model',
    'ratedShutterLife',
    'rawFormats',
    'readoutMethod',
    'releaseYear',
    'shutterType',
    'slug',
  ];
  const allowedMethods = new Set(['exif-makernote', 'usb-ptp-nvram', 'in-camera-service-menu']);
  const slugs = new Set();

  for (const cam of cameras) {
    assert.deepEqual(
      Object.keys(cam).sort(),
      allowedKeys,
      `Unexpected schema keys in ${cam.slug || 'unknown'}`
    );
    assert.equal(typeof cam.slug, 'string');
    assert.ok(!slugs.has(cam.slug), `Duplicate slug: ${cam.slug}`);
    slugs.add(cam.slug);
    assert.equal(typeof cam.brand, 'string');
    assert.equal(typeof cam.model, 'string');
    assert.ok(Array.isArray(cam.exifModelAliases) && cam.exifModelAliases.length >= 1);
    assert.equal(typeof cam.releaseYear, 'number');
    assert.ok(cam.ratedShutterLife === null || Number.isInteger(cam.ratedShutterLife));
    assert.equal(typeof cam.shutterType, 'string');
    assert.ok(Array.isArray(cam.rawFormats) && cam.rawFormats.length >= 1);
    assert.equal(typeof cam.embedsShutterCountInFile, 'boolean');
    assert.ok(allowedMethods.has(cam.readoutMethod), `Invalid readoutMethod: ${cam.readoutMethod}`);
  }
});

test('Browser entry (src/index.mjs) has zero node:* imports and supports inspectBlob()', async () => {
  const browserIndexSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.mjs'), 'utf8');
  assert.equal(
    /from\s+['"]node:/.test(browserIndexSrc),
    false,
    'Browser entry src/index.mjs must not import node:* built-ins'
  );
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'src', 'index.d.ts')));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'src', 'node.d.ts')));

  const browserMod = await import('../src/index.mjs');
  const mn = Buffer.alloc(40);
  mn.write('Nikon\0', 0, 'ascii');
  mn.set([0x02, 0x10, 0x00, 0x00], 6);
  mn.write('II', 10, 'ascii');
  mn.writeUInt16LE(42, 12);
  mn.writeUInt32LE(8, 14);
  mn.writeUInt16LE(1, 18);
  mn.writeUInt16LE(0x00a7, 20);
  mn.writeUInt16LE(4, 22);
  mn.writeUInt32LE(1, 24);
  mn.writeUInt32LE(7777, 28);

  const { buffer: nef } = buildSyntheticTiff({
    make: 'NIKON CORPORATION',
    model: 'NIKON Z 8',
    makerNoteBytes: mn,
  });

  const blobRes = await browserMod.inspectBlob(new Blob([nef]));
  assert.equal(blobRes.status, 'ok');
  assert.equal(blobRes.shutterCount, 7777);
});
