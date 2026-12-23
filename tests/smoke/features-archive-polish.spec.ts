import { deflateSync } from "node:zlib";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import {
  createArchive,
  createInvite,
  login,
  OWNER,
  registerViaInvite,
  uploadMedia,
} from "./helpers";

/**
 * End-to-end coverage for multi-page PDF OCR, TIFF preview generation, EXIF
 * capture dates and Media date/place filters, bulk media actions and Empty
 * Trash, Places deduplication/management, and Owner System status.
 * All data fictional.
 */
test.describe.configure({ mode: "serial" });

const VIEWER = {
  name: "Polish Viewer",
  email: "polish-viewer@example.test",
  password: "smoke-password-polish",
};

let page: Page;
let viewerContext: BrowserContext | undefined;
let treeId: string;

/** Multi-page PDF with real Helvetica text on every page. */
function sampleMultiPagePdf(pageTexts: string[]): Buffer {
  // Object layout:
  // 1: Catalog, 2: Pages, 3: Helvetica font,
  // For page i (0-based): pageObj = 4 + i*2, contentObj = 5 + i*2
  const kids = pageTexts.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const parts: string[] = [
    "%PDF-1.4\n",
    `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n`,
    `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${pageTexts.length}>>endobj\n`,
    `3 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n`,
  ];
  for (let i = 0; i < pageTexts.length; i++) {
    const pageObj = 4 + i * 2;
    const contentObj = 5 + i * 2;
    const stream = `BT /F1 24 Tf 72 700 Td (${pageTexts[i]}) Tj ET`;
    parts.push(
      `${pageObj} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]` +
        `/Resources<</Font<</F1 3 0 R>>>>/Contents ${contentObj} 0 R>>endobj\n`,
      `${contentObj} 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj\n`,
    );
  }
  parts.push(`trailer<</Root 1 0 R>>\n%%EOF\n`);
  return Buffer.from(parts.join(""), "latin1");
}

/** Valid 64x48 uncompressed baseline RGB TIFF (non-browser-renderable in Chromium). */
function sampleTiff(): Buffer {
  const width = 64;
  const height = 48;
  const pixels = Buffer.alloc(width * height * 3, 0x88);
  const headerSize = 8;
  const numEntries = 10;
  const ifdSize = 2 + numEntries * 12 + 4;
  const bpsOffset = headerSize + ifdSize;
  const pixelOffset = bpsOffset + 6;
  const buf = Buffer.alloc(pixelOffset + pixels.length);
  buf.write("II", 0, "ascii");
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(headerSize, 4);
  buf.writeUInt16LE(numEntries, headerSize);
  const entries: [number, number, number, number][] = [
    [256, 4, 1, width],
    [257, 4, 1, height],
    [258, 3, 3, bpsOffset],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, pixelOffset],
    [277, 3, 1, 3],
    [278, 4, 1, height],
    [279, 4, 1, pixels.length],
    [284, 3, 1, 1],
  ];
  let pos = headerSize + 2;
  for (const [tag, type, count, val] of entries) {
    buf.writeUInt16LE(tag, pos);
    buf.writeUInt16LE(type, pos + 2);
    buf.writeUInt32LE(count, pos + 4);
    if (type === 3 && count === 1) buf.writeUInt16LE(val, pos + 8);
    else buf.writeUInt32LE(val, pos + 8);
    pos += 12;
  }
  buf.writeUInt32LE(0, pos);
  buf.writeUInt16LE(8, bpsOffset);
  buf.writeUInt16LE(8, bpsOffset + 2);
  buf.writeUInt16LE(8, bpsOffset + 4);
  pixels.copy(buf, pixelOffset);
  return buf;
}

/** Valid JPEG with an EXIF APP1 DateTimeOriginal entry and a salt byte for distinct hashes. */
function sampleJpegWithExif(dateStr: string, saltByte: number): Buffer {
  const baseJpeg = Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
    "base64",
  );
  const dateBuf = Buffer.from(`${dateStr}\0`, "ascii");
  const ifd0Offset = 8;
  const exifIfdOffset = ifd0Offset + 2 + 12 + 4;
  const dateOffset = exifIfdOffset + 2 + 12 + 4;
  const tiff = Buffer.alloc(dateOffset + dateBuf.length);
  tiff.write("II", 0, "ascii");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(ifd0Offset, 4);
  tiff.writeUInt16LE(1, ifd0Offset);
  tiff.writeUInt16LE(0x8769, ifd0Offset + 2);
  tiff.writeUInt16LE(4, ifd0Offset + 4);
  tiff.writeUInt32LE(1, ifd0Offset + 6);
  tiff.writeUInt32LE(exifIfdOffset, ifd0Offset + 10);
  tiff.writeUInt32LE(0, ifd0Offset + 14);
  tiff.writeUInt16LE(1, exifIfdOffset);
  tiff.writeUInt16LE(0x9003, exifIfdOffset + 2);
  tiff.writeUInt16LE(2, exifIfdOffset + 4);
  tiff.writeUInt32LE(dateBuf.length, exifIfdOffset + 6);
  tiff.writeUInt32LE(dateOffset, exifIfdOffset + 10);
  tiff.writeUInt32LE(0, exifIfdOffset + 14);
  dateBuf.copy(tiff, dateOffset);
  const app1Body = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
  const app1 = Buffer.alloc(4 + app1Body.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(app1Body.length + 2, 2);
  app1Body.copy(app1, 4);
  const com = Buffer.from([0xff, 0xfe, 0x00, 0x03, saltByte]);
  return Buffer.concat([baseJpeg.subarray(0, 2), app1, com, baseJpeg.subarray(2)]);
}

/** Tiny valid PNG whose pixel shade varies by `shade` for distinct SHA-256 hashes. */
function samplePngShade(shade: number): Buffer {
  const width = 48;
  const height = 36;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (tag: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(tag, "ascii"), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.concat(
    Array.from({ length: height }, () =>
      Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, shade)]),
    ),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function pollUntil(url: string, check: () => Promise<boolean>, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await page.goto(url);
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting on ${url}`);
    await page.waitForTimeout(2_000);
  }
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, OWNER.email, OWNER.password);
  treeId = await createArchive(page, "Archive Polish Smoke");
});

test.afterAll(async () => {
  await viewerContext?.close();
  await page.close();
});

test("multi-page PDF OCR processes page-by-page past 20 pages", async () => {
  test.setTimeout(180_000);
  const pages = Array.from({ length: 22 }, (_, i) =>
    i === 0 ? "Fictional Folio One" : i === 21 ? "Fictional Folio Twentytwo" : `Page ${i + 1} note`,
  );
  const pdfId = await uploadMedia(
    page,
    treeId,
    "chronicle-22p.pdf",
    "application/pdf",
    sampleMultiPagePdf(pages),
  );

  await pollUntil(
    `/trees/${treeId}/media/${pdfId}`,
    async () => {
      const details = page.locator("details", { hasText: "Extracted text" });
      if ((await details.count()) === 0) return false;
      const text = await details.textContent();
      return Boolean(text && /Folio Twentytwo/i.test(text));
    },
    150_000,
  );
  const ocrSection = page.locator("details", { hasText: "Extracted text" });
  await expect(ocrSection).toContainText(/Folio One/i);
  await expect(ocrSection).toContainText("--- Page 22 ---");
});

test("TIFF scan generates a browser-renderable preview derivative with FaceTagger", async () => {
  test.setTimeout(120_000);
  const tiffId = await uploadMedia(page, treeId, "estate-scan.tiff", "image/tiff", sampleTiff());

  await pollUntil(`/trees/${treeId}/media/${tiffId}`, async () => {
    const img = page.locator('img[src*="/derivatives/"]').first();
    if ((await img.count()) === 0) return false;
    return img.evaluate((el) => {
      const image = el as unknown as { complete: boolean; naturalWidth: number };
      return image.complete && image.naturalWidth > 0;
    });
  });

  // Click the rendered preview to create a manual face box — proves FaceTagger is live on TIFF.
  await page.locator('img[src*="/derivatives/"]').first().click();
  await expect(page.getByText("Who is this?")).toBeVisible();
  await page.getByRole("button", { name: "Save tag" }).click();
  await expect(page.getByText("Who is this?")).toHaveCount(0);

  const original = await page.request.get(`/api/trees/${treeId}/media/${tiffId}/original`);
  expect(original.status()).toBe(200);
  expect(original.headers()["content-type"]).toBe("image/tiff");
});

test("EXIF date prefills blank dates, never overwrites manual edits, and Media filters by date & place", async () => {
  test.setTimeout(150_000);
  const photo1Id = await uploadMedia(
    page,
    treeId,
    "harbor-1984.jpg",
    "image/jpeg",
    sampleJpegWithExif("1984:07:14 10:30:00", 1),
  );
  await pollUntil(`/trees/${treeId}/media/${photo1Id}`, async () => {
    return (await page.getByText(/July 14, 1984/).count()) > 0;
  });

  // Override date manually and set place, then reprocess: manual date must survive.
  await page.locator('summary[aria-label="Edit details"]').click();
  await page.getByLabel("Title").fill("Harbor Picnic");
  await page.getByLabel("Year").fill("1972");
  await page.getByLabel("Month").fill("");
  await page.getByLabel("Day").fill("");
  await page.getByLabel("Place").fill("Harborview, Maine");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/media/${photo1Id}$`));
  await expect(page.getByRole("heading", { name: "Harbor Picnic" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Harborview, Maine" }).first()).toBeVisible();

  await page.locator('summary[aria-label="More options"]').click();
  await page.getByRole("button", { name: "Regenerate previews" }).click();
  await pollUntil(`/trees/${treeId}/media/${photo1Id}`, async () => {
    return (await page.getByText("Preparing…").count()) === 0;
  });
  await expect(page.getByText(/^1972\b/).first()).toBeVisible();
  await expect(page.getByText(/July 14, 1984/)).toHaveCount(0);

  // Second photo with a different date and place.
  const photo2Id = await uploadMedia(
    page,
    treeId,
    "cedar-1999.jpg",
    "image/jpeg",
    sampleJpegWithExif("1999:10:05 12:00:00", 2),
  );
  await pollUntil(`/trees/${treeId}/media/${photo2Id}`, async () => {
    return (await page.getByText(/October 5, 1999/).count()) > 0;
  });
  await page.locator('summary[aria-label="Edit details"]').click();
  await page.getByLabel("Title").fill("Cedar Walk");
  await page.getByLabel("Place").fill("Cedar Ridge, Oregon");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/media/${photo2Id}$`));

  // Filter by place on the Media library page.
  await page.goto(`/trees/${treeId}/media?scope=all`);
  await page.getByLabel("Filter by place").selectOption({ label: "Harborview, Maine" });
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page.getByRole("link", { name: /Harbor Picnic/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Cedar Walk/ })).toHaveCount(0);

  // Filter by year range on the Media library page.
  await page.goto(`/trees/${treeId}/media?scope=all`);
  await page.getByLabel("From year").fill("1995");
  await page.getByLabel("To year").fill("2005");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page.getByRole("link", { name: /Cedar Walk/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Harbor Picnic/ })).toHaveCount(0);
});

test("bulk media tag, collection, move to Trash, and admin Empty Trash", async () => {
  await page.goto(`/trees/${treeId}/collections/new`);
  await page.getByLabel("Name").fill("Bulk Test Album");
  await page.getByRole("button", { name: "Create collection" }).click();
  await page.waitForURL(/\/collections\/[0-9a-f-]{36}/);
  const collectionId = page.url().match(/\/collections\/([0-9a-f-]{36})/)![1]!;

  await uploadMedia(page, treeId, "bulk-alpha.png", "image/png", samplePngShade(0x41));
  await uploadMedia(page, treeId, "bulk-beta.png", "image/png", samplePngShade(0x82));

  await page.goto(`/trees/${treeId}/media?scope=all`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select bulk-alpha.png" }).click();
  await page.getByRole("button", { name: "Select bulk-beta.png" }).click();
  await expect(page.getByText("2 selected")).toBeVisible();

  await page.getByLabel("Tag name for selected media").fill("archival-batch");
  await page.getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByText(/Tagged 2 items with “archival-batch”/)).toBeVisible();

  // Filter to the newly applied tag and bulk-add both to the collection.
  await page.locator('select[name="tag"]').selectOption({ label: "archival-batch" });
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page.getByRole("link", { name: /bulk-alpha\.png/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /bulk-beta\.png/ })).toBeVisible();

  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all on page" }).click();
  await page.getByLabel("Collection for selected media").selectOption(collectionId);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(/Added 2 items to “Bulk Test Album”/)).toBeVisible();

  await page.goto(`/trees/${treeId}/collections/${collectionId}`);
  await expect(page.getByText("2 item(s)", { exact: false })).toBeVisible();

  // Bulk move both tagged items to Trash, then Empty Trash permanently.
  await page.goto(`/trees/${treeId}/media?scope=all`);
  await page.locator('select[name="tag"]').selectOption({ label: "archival-batch" });
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all on page" }).click();
  await page.getByRole("button", { name: "Move to Trash" }).click();
  await expect(page.getByText("Moved 2 items to Trash.")).toBeVisible();

  await page.goto(`/trees/${treeId}/trash`);
  await expect(page.getByText("bulk-alpha.png", { exact: true })).toBeVisible();
  await expect(page.getByText("bulk-beta.png", { exact: true })).toBeVisible();

  await page.getByText("Empty Trash…").click();
  await page.getByLabel("Type EMPTY to confirm").fill("EMPTY");
  await page.getByRole("button", { name: "Empty Trash permanently" }).click();
  await expect(page.getByText("Permanently removed 2 items.")).toBeVisible();
  await expect(page.getByText("No media in Trash.")).toBeVisible();
});

test("places deduplicate case-insensitively, link from Search, rename, and merge", async () => {
  // Lowercase variant of "Harborview, Maine" must reuse the existing place row.
  await page.goto(`/trees/${treeId}/people/new`);
  await page.getByLabel("Full name").fill("Gideon Marsh");
  await page.locator('input[name="birthPlace"]').fill("harborview, maine");
  await page.getByRole("button", { name: "Add person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}/);
  await expect(page.getByRole("link", { name: "Harborview, Maine" })).toBeVisible();

  // Second place to rename and merge into Harborview, Maine.
  await page.goto(`/trees/${treeId}/people/new`);
  await page.getByLabel("Full name").fill("Lydia Marsh");
  await page.locator('input[name="birthPlace"]').fill("Harborview Port, ME");
  await page.getByRole("button", { name: "Add person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}/);

  await page.goto(`/trees/${treeId}/people?scope=all`);
  await page.getByRole("link", { name: "Places", exact: true }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/places$`));
  await expect(page.getByRole("link", { name: /Harborview, Maine/ })).toHaveCount(1);
  await expect(page.getByRole("link", { name: /Harborview Port, ME/ })).toHaveCount(1);

  // Search place chip navigates to the place detail page.
  await page.goto(`/trees/${treeId}/search?q=Harborview&scope=all`);
  await page.getByRole("link", { name: /Harborview, Maine/ }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/places/[0-9a-f-]{36}$`));
  await expect(page.getByRole("link", { name: /Gideon Marsh/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Harbor Picnic/ })).toBeVisible();

  // Rename Harborview Port, ME, then merge it into Harborview, Maine.
  await page.goto(`/trees/${treeId}/places`);
  await page.getByRole("link", { name: /Harborview Port, ME/ }).click();
  await page.getByLabel("Display name").fill("Harborview Harbor, ME");
  await page.getByLabel("Notes (optional)").fill("Old port district");
  await page.getByRole("button", { name: "Save place" }).click();
  await expect(page.getByText("Place updated.")).toBeVisible();
  await expect(page.getByRole("heading", { name: /Harborview Harbor, ME/ })).toBeVisible();

  await page.getByText("Merge into another place…").click();
  await page.getByLabel("Destination place").selectOption({ label: "Harborview, Maine" });
  await page.getByRole("button", { name: "Merge places" }).click();
  await expect(page.getByText(/Places merged/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Gideon Marsh/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Lydia Marsh/ })).toBeVisible();

  // Places directory reflects the consolidated live people & media counts.
  await page.goto(`/trees/${treeId}/places`);
  const harborRow = page.getByRole("link", { name: /Harborview, Maine/ });
  await expect(harborRow).toContainText("2 people");
  await expect(harborRow).toContainText("1 media");
});

test("Owner System status reports healthy services and blocks non-owners", async ({ browser }) => {
  await page.goto("/admin/status");
  await expect(page.getByRole("heading", { name: "System status" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "PostgreSQL" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Valkey" })).toBeVisible();
  await expect(page.getByText("Healthy", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByText("Media processing", { exact: true })).toBeVisible();

  const token = await createInvite(page, treeId, "viewer");
  viewerContext = await registerViaInvite(browser, token, VIEWER, treeId);
  const viewerPage = viewerContext.pages()[0] ?? (await viewerContext.newPage());
  const statusResponse = await viewerPage.goto("/admin/status");
  expect(statusResponse?.status()).toBe(404);

  // Viewers also cannot see the bulk Select button on Media.
  await viewerPage.goto(`/trees/${treeId}/media?scope=all`);
  await expect(viewerPage.getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
});
