import fs from 'node:fs';
import { MAX_HEADER_BYTES, inspectBuffer } from './index.mjs';

export * from './index.mjs';

/**
 * Node.js helper: reads only the first 2 MB header slice of a local RAW/JPEG file
 * from disk and inspects its EXIF/MakerNote shutter count tag.
 */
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
