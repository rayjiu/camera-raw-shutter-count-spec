# Camera RAW & EXIF Shutter Count Binary Specification

An open-source, byte-level technical reference for locating and decoding camera shutter actuation counters inside TIFF, JPEG, `.NEF`, `.ARW`, `.RAF`, `.DNG`, `.PEF`, and `.CR3` files — paired with an open hardware shutter-life dataset and a zero-dependency Node.js inspection CLI.

> **Prefer a zero-install browser tool?**
> If you do not want to run a CLI — or need to decode complex ISOBMFF `.CR3` / `.ARW` / `.DNG` files, compare actuations against official rated shutter life percentages, or export a tamper-evident used-camera verification card — use the **100% browser-local WebAssembly edition (0 bytes uploaded, works offline once loaded)**:
>
> 👉 **[ShutterVerify.com — Free Local Camera Shutter Count Checker](https://shutterverify.com)**

---

## Byte-Level MakerNote Specification

Every major camera manufacturer embeds shutter telemetry inside the proprietary EXIF **`MakerNote` (`0x927C`)** tag — or omits it from image files entirely in favor of NVRAM.

| Brand | Formats | Endianness | Container / Header Magic | Shutter Tag | Structure / Encoding | Online Test |
| --- | --- | --- | --- | --- | --- | --- |
| **Nikon** | `.NEF`, `.JPG` | LE (`II`) / BE (`MM`) | `"Nikon\0"` + 4B ver + embedded TIFF at `+10` | **`0x00A7`** | Plain `uint32` (`LONG`) | [Test Nikon .NEF/.JPG online →](https://shutterverify.com/nikon-shutter-count) |
| **Fujifilm** | `.RAF`, `.JPG` | BE `.RAF` header; LE MakerNote | `"FUJIFILMCCD-RAW "` → BE `uint32` @ byte `84` → `"FUJIFILM"` + LE offset | **`0x1438`** | `uint16` / `uint32` (`ImageCount`) | [Test Fujifilm .RAF/.JPG online →](https://shutterverify.com/fujifilm-shutter-count) |
| **Sony Alpha** | `.ARW`, `.JPG`, `.HIF` | Little-Endian (`II`) | Raw IFD (offsets relative to outer TIFF) | **`0x9050`** | Mod-249 cubic substitution cipher → LE `uint32` | [Test Sony Alpha .ARW/.JPG online →](https://shutterverify.com/sony-shutter-count) |
| **Ricoh GR / Pentax** | `.DNG`, `.PEF`, `.JPG` | BE (`MM`) / LE (`II`) | `"PENTAX \0"` or `"AOC\0"` + 2B endianness | **`0x005D`** | 4B BE `uint32` XOR `Date (0x0006)` XOR `Time (0x0007)` | — |
| **Canon EOS** | `.CR3`, `.CR2`, `.JPG` | BE ISOBMFF / LE TIFF | `.CR3`: `ftyp` (`crx `) → `moov/uuid/CMT3` | `CMT3` / NVRAM | Model-dependent `.CR3` MakerNote or USB PTP NVRAM | [Canon .CR3 & USB Compatibility Matrix →](https://shutterverify.com/canon-shutter-count) |

---

### 1. Nikon (`.NEF` / `.JPG`)

- **Container path**: TIFF (`.NEF`) or JPEG `APP1` (`0xFFE1`, `"Exif\0\0"`) → `IFD0` → `ExifIFDPointer (0x8769)` → `MakerNote (0x927C)`.
- **Nikon Type 3 MakerNote layout**:
  - Bytes `0..5`: `"Nikon\0"` (`4E 69 6B 6F 6E 00`)
  - Bytes `6..9`: Version bytes (e.g. `02 10 00 00`)
  - Bytes `10..17`: Embedded TIFF header (`II\x2A\x00` or `MM\x00\x2A` + 4-byte IFD offset, typically `0x00000008`). All offsets inside the Nikon MakerNote IFD are relative to byte `10`.
- **Target tag**: **`0x00A7`** (`ShutterCount`), stored as an unencrypted `uint32`.
- **Electronic-only flagships (`Nikon Z8`, `Nikon Z9`)**: Neither body has a mechanical focal-plane shutter. Tag `0x00A7` is still written and increments with shutter releases, but represents electronic actuation count with zero mechanical curtain wear.
- [Test Nikon .NEF/.JPG online →](https://shutterverify.com/nikon-shutter-count)

---

### 2. Fujifilm (`.RAF` / `.JPG`)

- **`.RAF` binary envelope**:
  - Bytes `0..15`: 16-byte ASCII signature `"FUJIFILMCCD-RAW "`
  - Byte `84` (`0x54`): Big-Endian `uint32` offset pointing to the embedded JPEG (`0xFF 0xD8`).
  - Byte `88` (`0x58`): Big-Endian `uint32` byte length of the embedded JPEG.
- **Fujifilm MakerNote layout** (inside the embedded JPEG's `APP1` EXIF or standalone `.JPG`):
  - Bytes `0..7`: `"FUJIFILM"`
  - Bytes `8..11`: Little-Endian `uint32` IFD offset (typically `0x0000000C` = 12), relative to the start of the `"FUJIFILM"` MakerNote payload.
- **Target tag**: **`0x1438`** (`ImageCount`), stored as `uint16` or `uint32`. Present on X-T3, X-T4, X-T5, X-H2, X-H2S, X-S10, X-S20, X100V, X100VI, and GFX bodies (counts mechanical and electronic/EFCS releases together).
- [Test Fujifilm .RAF/.JPG online →](https://shutterverify.com/fujifilm-shutter-count)

---

### 3. Sony Alpha (`.ARW` / `.JPG` / `.HIF`)

Sony stores shutter telemetry inside MakerNote **Tag `0x9050`** (`UNDEFINED` binary block). Unlike Nikon or Fujifilm, Sony's MakerNote has **no header prefix** — it begins immediately with the 2-byte IFD entry count, and all value offsets are relative to the **outer TIFF header**.

#### Mod-249 Cubic Substitution Cipher

Sony obfuscates Tag `0x9050` byte-by-byte using a deterministic substitution cipher over $\mathbb{Z}_{249}$:

- **Encryption** for plaintext byte $p \in [0, 248]$:
  $$c = p^3 \bmod 249$$
- **Identity range** for $p \in [249, 255]$:
  $$c = p$$

Because $249 = 3 \times 83$, $\varphi(249) = 2 \times 82 = 164$, and $\gcd(3, 164) = 1$, the map $p \mapsto p^3 \bmod 249$ is a bijection on $\{0, \dots, 248\}$. Its exact algebraic inverse is:

$$p = c^{55} \bmod 249 \quad (\text{since } 3 \times 55 = 165 \equiv 1 \pmod{164})$$

In practice, build a 256-byte inverse lookup table once at startup:

```ts
export function buildSonyDecryptLut(): Uint8Array {
  const lut = new Uint8Array(256);
  for (let p = 0; p < 249; p++) {
    lut[(p * p * p) % 249] = p;
  }
  for (let p = 249; p < 256; p++) {
    lut[p] = p;
  }
  return lut;
}

export function decryptSony9050(encrypted: Uint8Array): Uint8Array {
  const lut = buildSonyDecryptLut();
  const out = new Uint8Array(encrypted.length);
  for (let i = 0; i < encrypted.length; i++) {
    out[i] = lut[encrypted[i]];
  }
  return out;
}
```

#### Generational Offsets Inside Decrypted `0x9050`

The Little-Endian `uint32` shutter counter sits at different byte offsets depending on the camera generation:

| Layout | `ShutterCount` Offset | Auxiliary / Image Counter | Representative Bodies |
| --- | --- | --- | --- |
| **`Tag9050a`** | `0x0032` (50) | `0x004C` | `ILCE-7`, `ILCE-7M2`, `ILCE-7R`, `ILCE-7S`, `ILCE-6000`, `SLT-A99V` |
| **`Tag9050b` / `c`** | `0x003A` (58) | `0x01A0` / `0x01AA` | `ILCE-7M3`, `ILCE-7RM2`, `ILCE-7RM3`, `ILCE-7RM4`, `ILCE-7SM2`, `ILCE-7SM3`, `ILCE-7C`, `ILCE-9`, `ILCE-9M2`, `ILCE-1`, `ILCE-6100/6300/6400/6500/6600` |
| **`Tag9050d`** | `0x003A` (58) | `0x0050` | `ILCE-7M4`, `ILCE-7RM5`, `ILCE-6700`, `ILCE-7CM2`, `ILCE-7CR` |

> Note: Global-shutter `ILCE-9M3` has no mechanical shutter and emits no mechanical shutter counter.
> [Test Sony Alpha .ARW/.JPG online →](https://shutterverify.com/sony-shutter-count)

---

### 4. Ricoh GR & Pentax (`.DNG` / `.PEF` / `.JPG`)

- **MakerNote location & headers**:
  - `.PEF` / `.JPG`: inside `ExifIFD` Tag `0x927C` (`"PENTAX \0"` + 2B endianness, IFD at `+10`, offsets relative to MakerNote start; or `"AOC\0"` + 2B endianness, IFD at `+6`, offsets relative to outer TIFF header).
  - `.DNG` (Ricoh GR III / GR IIIx & Pentax DNG): stored inside `IFD0` Tag **`0xC634` (`DNGPrivateData`)** starting with `"RICOH\0"` (6 bytes) + 2B endianness (`II`/`MM`), IFD at `+8`, offsets relative to `DNGPrivateData` start.
- **Target tag**: **`0x005D`** (`ShutterCount`), 4-byte Big-Endian `uint32` obfuscated via bitwise-NOT XOR with two sibling MakerNote tags:
  - Tag `0x0006` (`Date`): 4 bytes (`year_hi, year_lo, month, day`) as Big-Endian `uint32`
  - Tag `0x0007` (`Time`): 3 bytes (`hour, minute, second`) padded with trailing `0x00` as Big-Endian `uint32`
  - Formula: `shutterCount = (~(raw005D ^ dateU32 ^ timeU32)) >>> 0`

---

### 5. Canon EOS (`.CR3` ISOBMFF `moov/CMT3` vs. USB PTP NVRAM)

Canon cameras fall into two distinct architectural groups:

1. **No counter in image files (USB PTP NVRAM only)**: Legacy `.CR2` DSLRs (`EOS 5D Mark IV`, `6D Mark II`, `80D`, `7D Mark II`) and early `.CR3` mirrorless bodies (`EOS R`, `EOS RP`, `EOS R6`, `EOS 90D`) **physically do not write** the lifetime shutter count into photo files. The counter exists only in mainboard NVRAM and must be queried via USB PTP (e.g. `gphoto2 --get-config /main/status/shuttercounter`).
2. **Embedded `.CR3` counter (`moov/uuid/CMT3`)**: Newer DIGIC X bodies (`EOS R3`, `EOS R5`, `EOS R5 Mark II`, `EOS R6 Mark II`, `EOS R8`, etc.) embed shutter telemetry inside the `.CR3` ISOBMFF box hierarchy (`ftyp` = `crx ` → `moov` → `uuid` `85c0b687-820f-11e0-8111-f4ce462b6a48` → `CMT3` MakerNote).

See [`docs/canon-and-service-menus.md`](./docs/canon-and-service-menus.md) for the complete model-by-model Canon table plus OM System / Olympus and Panasonic Lumix in-camera service menu button sequences, or check online: [Canon .CR3 & USB Compatibility Matrix →](https://shutterverify.com/canon-shutter-count).

---

## Why EXIF `ImageNumber` (`0x9211`) Is NOT Your Shutter Count

A common pitfall in naive EXIF scripts is reading standard EXIF **`ImageNumber` (`0x9211`)** or DCF filename numbering (`DSC04821.ARW` / `IMG_1234.CR3`):

- **Resets on card swap or format**: Filename counters and `0x9211` roll over at `9999` or reset to `0001` whenever a formatted memory card is inserted or camera numbering is set to *Auto Reset*. They do **not** reflect lifetime mechanical wear.
- **Why editors break shutter inspection**: Exporting through **Adobe Lightroom**, **Photoshop**, **Capture One**, or messaging/social apps (WhatsApp, WeChat, Instagram, Apple Photos sharing) re-encodes the JPEG and **strips or corrupts the proprietary `MakerNote` (`0x927C`) block**. Always inspect an unmodified, straight-out-of-camera RAW or JPEG file.

---

## Programmatic API (Browser / TypeScript / Node.js) & CLI

Zero runtime dependencies, full TypeScript definitions (`.d.ts`), and conditional ESM exports so browser bundlers (Vite, Next.js, Astro, Webpack) never pull in `node:fs`.

```bash
npm install camera-raw-shutter-count-spec
```

### 1. Browser / Web Worker (`File` or `Uint8Array`)

```ts
import { inspectBlob, inspectBuffer } from 'camera-raw-shutter-count-spec';

// Reads only the first 2 MB header slice of a 70 MB RAW file locally in browser memory
const result = await inspectBlob(fileInput.files[0]);

if (result.status === 'ok') {
  console.log(`${result.make} ${result.model}: ${result.shutterCount} actuations (${result.tag})`);
}
```

### 2. Node.js / Bun (`inspectFile` + Open Hardware Dataset)

```ts
import { inspectFile } from 'camera-raw-shutter-count-spec';
import ratings from 'camera-raw-shutter-count-spec/data/camera-shutter-ratings.json' with { type: 'json' };

const result = inspectFile('./DSC01234.ARW');
if (result.status === 'ok') {
  console.log(result.shutterCount);
}
```

### 3. Hardware Shutter-Life Dataset

[`data/camera-shutter-ratings.json`](./data/camera-shutter-ratings.json) contains **62** mainstream mirrorless and DSLR bodies with pure hardware and format metadata:

- `slug`, `brand`, `model`, `exifModelAliases`, `releaseYear`
- `ratedShutterLife` (manufacturer-rated actuations or `null` for electronic-only / unrated leaf-shutter bodies)
- `shutterType`, `rawFormats`, `embedsShutterCountInFile`, `readoutMethod`

### 4. CLI Usage (Node.js >= 18, Zero Install via `npx`)

The reference CLI reads only the **first 2 MB** header slice of a local file:

```bash
# Run directly via npx without installing
npx camera-raw-shutter-count-spec /path/to/DSC01234.ARW

# Output machine-readable JSON
npx camera-raw-shutter-count-spec --json /path/to/DSC_0042.NEF

# Or run from a local clone
node bin/shutter-inspect.mjs /path/to/DSCF0100.RAF
```

For complex ISOBMFF `.CR3` containers, full ExifTool WebAssembly decoding, and visual lifespan grading directly in your browser (zero bytes uploaded), use **[shutterverify.com](https://shutterverify.com)**.

### Running Tests

```bash
node --test tests/spec.test.mjs
```

---

## License

[MIT](./LICENSE)
