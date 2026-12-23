import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { parseExifBuffer, parseExifDateString } from "./exif";

/** Build a valid TIFF/EXIF buffer (LE or BE) with optional Make/Model/DateTime/ExifIFD tags. */
function buildExifBuffer(options: {
  littleEndian?: boolean;
  withHeader?: boolean;
  make?: string;
  model?: string;
  dateTime?: string;
  dateTimeOriginal?: string;
  dateTimeDigitized?: string;
}): Buffer {
  const le = options.littleEndian ?? true;
  const writeU16 = (buf: Buffer, off: number, v: number) =>
    le ? buf.writeUInt16LE(v, off) : buf.writeUInt16BE(v, off);
  const writeU32 = (buf: Buffer, off: number, v: number) =>
    le ? buf.writeUInt32LE(v, off) : buf.writeUInt32BE(v, off);

  type Entry = { tag: number; type: number; value: string | number };
  const ifd0Entries: Entry[] = [];
  if (options.make !== undefined) ifd0Entries.push({ tag: 0x010f, type: 2, value: options.make });
  if (options.model !== undefined) ifd0Entries.push({ tag: 0x0110, type: 2, value: options.model });
  if (options.dateTime !== undefined) {
    ifd0Entries.push({ tag: 0x0132, type: 2, value: options.dateTime });
  }

  const exifEntries: Entry[] = [];
  if (options.dateTimeOriginal !== undefined) {
    exifEntries.push({ tag: 0x9003, type: 2, value: options.dateTimeOriginal });
  }
  if (options.dateTimeDigitized !== undefined) {
    exifEntries.push({ tag: 0x9004, type: 2, value: options.dateTimeDigitized });
  }

  const hasExifSub = exifEntries.length > 0;
  if (hasExifSub) ifd0Entries.push({ tag: 0x8769, type: 4, value: 0 });

  const buf = Buffer.alloc(1024);
  const prefix = options.withHeader ? 6 : 0;
  if (options.withHeader) Buffer.from("Exif\0\0", "ascii").copy(buf, 0);

  const tiff = prefix;
  buf.write(le ? "II" : "MM", tiff, "ascii");
  writeU16(buf, tiff + 2, 42);
  writeU32(buf, tiff + 4, 8);

  const ifd0Size = 2 + ifd0Entries.length * 12 + 4;
  const exifIfdRel = 8 + ifd0Size;
  const exifIfdSize = hasExifSub ? 2 + exifEntries.length * 12 + 4 : 0;
  let dataRel = exifIfdRel + exifIfdSize;

  const writeIfdBlock = (rel: number, entries: Entry[]) => {
    writeU16(buf, tiff + rel, entries.length);
    entries.forEach((entry, i) => {
      const off = tiff + rel + 2 + i * 12;
      writeU16(buf, off, entry.tag);
      writeU16(buf, off + 2, entry.type);
      if (entry.type === 4) {
        writeU32(buf, off + 4, 1);
        writeU32(buf, off + 8, entry.tag === 0x8769 ? exifIfdRel : Number(entry.value));
      } else {
        const strBuf = Buffer.from(`${String(entry.value)}\0`, "latin1");
        writeU32(buf, off + 4, strBuf.length);
        if (strBuf.length <= 4) {
          strBuf.copy(buf, off + 8);
        } else {
          writeU32(buf, off + 8, dataRel);
          strBuf.copy(buf, tiff + dataRel);
          dataRel += strBuf.length;
        }
      }
    });
    writeU32(buf, tiff + rel + 2 + entries.length * 12, 0);
  };

  writeIfdBlock(8, ifd0Entries);
  if (hasExifSub) writeIfdBlock(exifIfdRel, exifEntries);
  return buf.subarray(0, tiff + dataRel);
}

describe("parseExifDateString", () => {
  it("parses standard EXIF timestamps", () => {
    expect(parseExifDateString("1984:07:14 15:30:22", 2030)).toEqual({
      year: 1984,
      month: 7,
      day: 14,
    });
  });

  it("rejects zeroed, impossible, pre-photography, and far-future dates", () => {
    expect(parseExifDateString("0000:00:00 00:00:00", 2030)).toBeNull();
    expect(parseExifDateString("1984:02:31 12:00:00", 2030)).toBeNull();
    expect(parseExifDateString("1776:07:04 00:00:00", 2030)).toBeNull();
    expect(parseExifDateString("2099:01:01 00:00:00", 2030)).toBeNull();
    expect(parseExifDateString("not a date", 2030)).toBeNull();
  });
});

describe("parseExifBuffer", () => {
  it("prefers DateTimeOriginal over CreateDate and ModifyDate (little-endian)", () => {
    const buf = buildExifBuffer({
      littleEndian: true,
      make: "Kodak",
      model: "Instamatic 104",
      dateTime: "2020:01:02 03:04:05",
      dateTimeDigitized: "2010:05:06 07:08:09",
      dateTimeOriginal: "1972:08:19 14:22:00",
    });
    expect(parseExifBuffer(buf, 2030)).toEqual({
      date: { year: 1972, month: 8, day: 19 },
      capturedAt: "1972:08:19 14:22:00",
      make: "Kodak",
      model: "Instamatic 104",
    });
  });

  it("handles big-endian TIFF headers with Exif prefix and falls back to ModifyDate", () => {
    const buf = buildExifBuffer({
      littleEndian: false,
      withHeader: true,
      make: "Nikon",
      dateTime: "1995:11:03 09:00:00",
      dateTimeOriginal: "0000:00:00 00:00:00",
    });
    expect(parseExifBuffer(buf, 2030)).toEqual({
      date: { year: 1995, month: 11, day: 3 },
      capturedAt: "1995:11:03 09:00:00",
      make: "Nikon",
      model: null,
    });
  });

  it("survives truncated or corrupt buffers without throwing", () => {
    expect(parseExifBuffer(Buffer.alloc(0))).toBeNull();
    expect(parseExifBuffer(Buffer.from("not-exif"))).toBeNull();
    expect(parseExifBuffer(Buffer.from("II*\0\xff\xff\xff\xff", "latin1"))).toBeNull();
  });

  it("round-trips EXIF embedded in a real JPEG via sharp", async () => {
    const jpeg = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 120, g: 110, b: 100 } },
    })
      .withExif({
        IFD0: { Make: "Canon", Model: "AE-1" },
        IFD2: { DateTimeOriginal: "1981:06:21 11:30:00" },
      })
      .jpeg()
      .toBuffer();
    const meta = await sharp(jpeg).metadata();
    expect(meta.exif).toBeDefined();
    expect(parseExifBuffer(meta.exif!, 2030)).toEqual({
      date: { year: 1981, month: 6, day: 21 },
      capturedAt: "1981:06:21 11:30:00",
      make: "Canon",
      model: "AE-1",
    });
  });
});
