export type SupportedBrand = 'Nikon' | 'Fujifilm' | 'Sony' | 'Ricoh' | 'Pentax' | 'Canon';

export type ShutterInspectStatus =
  | 'ok'
  | 'requires-wasm-cr3'
  | 'usb-ptp-required'
  | 'no-mechanical-shutter'
  | 'makernote-stripped'
  | 'no-makernote'
  | 'no-exif-ifd'
  | 'not-found'
  | 'unsupported';

export interface ShutterInspectSuccess {
  status: 'ok';
  brand: Exclude<SupportedBrand, 'Canon'>;
  container: string;
  make: string;
  model: string;
  tag: string;
  shutterCount: number;
  note?: string;
}

export interface ShutterInspectDiagnostic {
  status: Exclude<ShutterInspectStatus, 'ok'>;
  container: string;
  brand?: SupportedBrand;
  make?: string;
  model?: string;
  software?: string;
  message: string;
}

export type ShutterInspectResult = ShutterInspectSuccess | ShutterInspectDiagnostic;

export interface CameraShutterRating {
  slug: string;
  brand: string;
  model: string;
  exifModelAliases: string[];
  releaseYear: number;
  ratedShutterLife: number | null;
  shutterType: string;
  rawFormats: string[];
  embedsShutterCountInFile: boolean;
  readoutMethod: 'exif-makernote' | 'usb-ptp-nvram' | 'in-camera-service-menu';
}

/** Default header byte slice length (2 MiB). */
export declare const MAX_HEADER_BYTES: number;

/** Builds the 256-byte inverse lookup table for Sony's mod-249 cubic substitution cipher. */
export declare function buildSonyDecryptLut(): Uint8Array;

/** Decrypts a Sony MakerNote Tag 0x9050 payload using the mod-249 cubic substitution LUT. */
export declare function decryptSony9050(encryptedBytes: Uint8Array | ArrayBuffer): Uint8Array;

/** Decrypts a Pentax / Ricoh MakerNote Tag 0x005D value using Date (0x0006) & Time (0x0007). */
export declare function decryptPentax005D(
  rawBytes: Uint8Array | ArrayBuffer,
  dateBytes?: Uint8Array | null,
  timeBytes?: Uint8Array | null
): number;

/**
 * Inspects a binary RAW/JPEG header buffer (`Uint8Array` or `ArrayBuffer`).
 * Pure JavaScript (`DataView`) with zero Node.js dependencies — safe for browsers & Workers.
 */
export declare function inspectBuffer(input: Uint8Array | ArrayBuffer): ShutterInspectResult;

/**
 * Slices the first `maxBytes` (default 2 MiB) of a `File` or `Blob` and extracts
 * the camera shutter count locally without loading the entire RAW file into memory.
 */
export declare function inspectBlob(blob: Blob, maxBytes?: number): Promise<ShutterInspectResult>;

/**
 * Reads only the first 2 MiB header slice of a local RAW/JPEG file on disk (Node.js)
 * and extracts its EXIF/MakerNote shutter count tag.
 */
export declare function inspectFile(filePath: string | URL): ShutterInspectResult;
