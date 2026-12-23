import { validateDateParts } from "@familyarchive/shared";
import sharp from "sharp";

/**
 * Minimal zero-dependency EXIF reader for uploaded photos. Reads capture dates
 * (preferring DateTimeOriginal over CreateDate over ModifyDate) and camera
 * make/model while deliberately ignoring GPS sub-IFDs for privacy.
 */

export interface ExifDate {
  year: number;
  month: number;
  day: number;
}

export interface ExifMetadata {
  date: ExifDate | null;
  capturedAt: string | null;
  make: string | null;
  model: string | null;
}

const EXIF_HEADER = Buffer.from("Exif\0\0", "ascii");
const TAG_MAKE = 0x010f;
const TAG_MODEL = 0x0110;
const TAG_DATETIME = 0x0132;
const TAG_EXIF_IFD_POINTER = 0x8769;
const TAG_DATETIME_ORIGINAL = 0x9003;
const TAG_DATETIME_DIGITIZED = 0x9004;

const TYPE_ASCII = 2;
const TYPE_LONG = 4;

/** Oldest surviving photograph is 1826; anything earlier is a broken camera clock. */
const MIN_PHOTO_YEAR = 1826;

/** Parse an EXIF timestamp ("YYYY:MM:DD HH:MM:SS") into validated Y/M/D parts. */
export function parseExifDateString(
  raw: string,
  maxYear: number = new Date().getUTCFullYear() + 1,
): ExifDate | null {
  const match = raw.trim().match(/^(\d{4})[:/-](\d{2})[:/-](\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_PHOTO_YEAR || year > maxYear) return null;
  if (validateDateParts({ year, month, day, approx: false }) !== null) return null;
  return { year, month, day };
}

function cleanAscii(raw: string): string | null {
  // Strip trailing NULs and non-printable control characters.
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/\u0000.*$/s, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 100);
  return cleaned || null;
}

function readU16(buf: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
}

function readU32(buf: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

interface IfdTags {
  strings: Map<number, string>;
  longs: Map<number, number>;
}

/** Read ASCII and LONG tags from one TIFF IFD; silently skips truncated entries. */
function readIfd(
  buf: Buffer,
  tiffStart: number,
  ifdRelOffset: number,
  littleEndian: boolean,
): IfdTags {
  const strings = new Map<number, string>();
  const longs = new Map<number, number>();
  const ifdOffset = tiffStart + ifdRelOffset;
  if (ifdRelOffset < 0 || ifdOffset + 2 > buf.length) return { strings, longs };

  const count = readU16(buf, ifdOffset, littleEndian);
  const maxEntries = Math.min(count, 256);
  for (let i = 0; i < maxEntries; i++) {
    const entry = ifdOffset + 2 + i * 12;
    if (entry + 12 > buf.length) break;

    const tag = readU16(buf, entry, littleEndian);
    const type = readU16(buf, entry + 2, littleEndian);
    const valueCount = readU32(buf, entry + 4, littleEndian);

    if (type === TYPE_LONG && valueCount >= 1) {
      longs.set(tag, readU32(buf, entry + 8, littleEndian));
    } else if (type === TYPE_ASCII && valueCount > 0 && valueCount <= 4096) {
      let strStart: number;
      if (valueCount <= 4) {
        strStart = entry + 8;
      } else {
        const rel = readU32(buf, entry + 8, littleEndian);
        strStart = tiffStart + rel;
      }
      if (strStart >= tiffStart && strStart + valueCount <= buf.length) {
        const text = cleanAscii(buf.subarray(strStart, strStart + valueCount).toString("latin1"));
        if (text) strings.set(tag, text);
      }
    }
  }
  return { strings, longs };
}

/**
 * Parse raw EXIF bytes (either starting directly with the TIFF II/MM header,
 * as `sharp().metadata().exif` provides, or prefixed with `"Exif\0\0"`).
 */
export function parseExifBuffer(
  buf: Buffer,
  maxYear: number = new Date().getUTCFullYear() + 1,
): ExifMetadata | null {
  let tiffStart = 0;
  if (buf.length >= 6 && buf.subarray(0, 6).equals(EXIF_HEADER)) {
    tiffStart = 6;
  }
  if (tiffStart + 8 > buf.length) return null;

  const byteOrder = buf.subarray(tiffStart, tiffStart + 2).toString("ascii");
  let littleEndian: boolean;
  if (byteOrder === "II") littleEndian = true;
  else if (byteOrder === "MM") littleEndian = false;
  else return null;

  if (readU16(buf, tiffStart + 2, littleEndian) !== 42) return null;
  const ifd0RelOffset = readU32(buf, tiffStart + 4, littleEndian);
  const ifd0 = readIfd(buf, tiffStart, ifd0RelOffset, littleEndian);

  const exifPtr = ifd0.longs.get(TAG_EXIF_IFD_POINTER);
  const exifIfd =
    exifPtr !== undefined ? readIfd(buf, tiffStart, exifPtr, littleEndian) : undefined;

  const candidates = [
    exifIfd?.strings.get(TAG_DATETIME_ORIGINAL),
    exifIfd?.strings.get(TAG_DATETIME_DIGITIZED),
    ifd0.strings.get(TAG_DATETIME),
  ];

  let date: ExifDate | null = null;
  let capturedAt: string | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = parseExifDateString(candidate, maxYear);
    if (parsed) {
      date = parsed;
      capturedAt = candidate;
      break;
    }
  }

  const make = ifd0.strings.get(TAG_MAKE) ?? null;
  const model = ifd0.strings.get(TAG_MODEL) ?? null;
  if (!date && !make && !model) return null;

  return { date, capturedAt, make, model };
}

/** Best-effort EXIF extraction from an image file; returns null if unreadable or absent. */
export async function extractImageExif(filePath: string): Promise<ExifMetadata | null> {
  try {
    const meta = await sharp(filePath, { failOn: "none" }).metadata();
    if (!meta.exif || meta.exif.length === 0) return null;
    return parseExifBuffer(meta.exif);
  } catch {
    return null;
  }
}
