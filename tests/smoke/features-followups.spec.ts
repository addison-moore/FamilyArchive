import { deflateSync } from "node:zlib";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import {
  createArchive,
  login,
  OWNER,
  pickPerson,
  registerViaInvite,
  submitAction,
  uploadMedia,
} from "./helpers";

/**
 * End-to-end coverage for ancestor-cycle prevention, tag management, single-use
 * invite links, suggestion resolution email (when Mailpit is active), search cap
 * disclosure with per-group pagination, and audit log filtering/pagination plus
 * instance-level archive-deletion retention. All data fictional.
 */
test.describe.configure({ mode: "serial" });

const MAILPIT = process.env.MAILPIT_URL ?? "http://localhost:8025";

const SINGLE_USE_VIEWER = {
  name: "Fenella Bramblewick",
  email: `single-use-viewer-${Date.now()}@example.test`,
  password: "smoke-password-single-1",
};

let page: Page;
let viewerContext: BrowserContext | undefined;
let treeId: string;
let mailpitUp = false;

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

function gedcomWithPeople(count: number, surname: string): Buffer {
  const lines = [
    "0 HEAD",
    "1 SOUR FamilyArchive-Smoke",
    "1 GEDC",
    "2 VERS 5.5.1",
    "2 FORM LINEAGE-LINKED",
    "1 CHAR UTF-8",
  ];
  for (let i = 1; i <= count; i++) {
    const padded = String(i).padStart(2, "0");
    lines.push(`0 @I${i}@ INDI`, `1 NAME Member${padded} /${surname}/`, "1 SEX U");
  }
  lines.push("0 TRLR", "");
  return Buffer.from(lines.join("\n"), "utf8");
}

async function createPerson(fullName: string): Promise<string> {
  await page.goto(`/trees/${treeId}/people/new`);
  await page.getByLabel("Full name").fill(fullName);
  await page.getByRole("button", { name: "Add person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}/);
  return page.url().match(/\/people\/([0-9a-f-]{36})/)![1]!;
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, OWNER.email, OWNER.password);
  treeId = await createArchive(page, "Followups Smoke Archive");
  try {
    mailpitUp = (await page.request.get(`${MAILPIT}/api/v1/messages`)).ok();
  } catch {
    mailpitUp = false;
  }
});

test.afterAll(async () => {
  await viewerContext?.close();
  await page.close();
});

test("ancestor-cycle guard blocks making a person their own ancestor", async () => {
  const granId = await createPerson("Oswin Elderberry");
  const parentId = await createPerson("Mabel Elderberry");
  const childId = await createPerson("Pippin Elderberry");

  // Link Oswin -> Mabel
  await page.goto(`/trees/${treeId}/people/${parentId}`);
  const parentDetails = page.locator("details", { hasText: "Add parent" });
  await parentDetails.locator("summary").click();
  await pickPerson(parentDetails.getByRole("combobox", { name: "Person" }), "Oswin Elderberry");
  await parentDetails.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("link", { name: "Oswin Elderberry" })).toBeVisible();

  // Link Mabel -> Pippin
  await page.goto(`/trees/${treeId}/people/${childId}`);
  const childParentDetails = page.locator("details", { hasText: "Add parent" });
  await childParentDetails.locator("summary").click();
  await pickPerson(
    childParentDetails.getByRole("combobox", { name: "Person" }),
    "Mabel Elderberry",
  );
  await childParentDetails.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("link", { name: "Mabel Elderberry" })).toBeVisible();

  // Now try to make Pippin a parent of Oswin -> must be refused as a cycle.
  await page.goto(`/trees/${treeId}/people/${granId}`);
  const granParentDetails = page.locator("details", { hasText: "Add parent" });
  await granParentDetails.locator("summary").click();
  await pickPerson(
    granParentDetails.getByRole("combobox", { name: "Person" }),
    "Pippin Elderberry",
  );
  await granParentDetails.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(/can't be their own ancestor/i)).toBeVisible();
  await expect(page.getByRole("link", { name: "Pippin Elderberry" })).toHaveCount(0);
});

test("single-use invite accepts one member, disappears from active invites, and rejects a second use", async ({
  browser,
}) => {
  await page.goto(`/trees/${treeId}/settings`);
  const inviteForm = page.locator('form:has([name="expiresInDays"])');
  await inviteForm.locator('select[name="role"]').selectOption("viewer");
  await inviteForm.getByLabel(/Single-use link/i).check();
  await inviteForm.getByRole("button", { name: "Create invite" }).click();
  await page.waitForURL(/invite=/);
  const token = new URL(page.url()).searchParams.get("invite")!;
  expect(token).toBeTruthy();

  await expect(page.getByText("single-use", { exact: true })).toBeVisible();

  // First person joins successfully.
  viewerContext = await registerViaInvite(browser, token, SINGLE_USE_VIEWER, treeId);

  // Active invites list no longer shows the consumed single-use invite.
  await page.goto(`/trees/${treeId}/settings`);
  await expect(page.getByText(token)).toHaveCount(0);

  // A second visitor opening the same link sees "Invite not valid".
  const secondContext = await browser.newContext();
  const secondPage = await secondContext.newPage();
  await secondPage.goto(`/invite/${token}`);
  await expect(secondPage.getByRole("heading", { name: "Invite not valid" })).toBeVisible();
  await expect(secondPage.getByText(/already used/i)).toBeVisible();
  await secondContext.close();
});

test("tag management lets editors rename, merge, and delete tags and blocks viewers", async () => {
  const photo1Id = await uploadMedia(
    page,
    treeId,
    "tag-one.png",
    "image/png",
    samplePngShade(0x51),
  );
  const photo2Id = await uploadMedia(
    page,
    treeId,
    "tag-two.png",
    "image/png",
    samplePngShade(0x92),
  );

  const addTagOnMedia = async (mediaId: string, tagName: string) => {
    await page.goto(`/trees/${treeId}/media/${mediaId}`);
    const infoPanel = page.locator("details", { has: page.locator('summary[aria-label="Info"]') });
    await infoPanel.locator('summary[aria-label="Info"]').click();
    const tagForm = infoPanel.locator('form:has(input[placeholder="Add a tag…"])');
    await tagForm.getByPlaceholder("Add a tag…").fill(tagName);
    await submitAction(page, tagForm.getByRole("button", { name: "Add", exact: true }));
    await expect(infoPanel.getByRole("link", { name: tagName, exact: true })).toBeVisible();
  };

  await addTagOnMedia(photo1Id, "harvest-1950");
  await addTagOnMedia(photo2Id, "harvst-1950");
  await addTagOnMedia(photo2Id, "scratch-tag");

  // Open Tags from Media header.
  await page.goto(`/trees/${treeId}/media?scope=all`);
  await page.getByRole("link", { name: "Tags", exact: true }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/tags$`));

  const tagRow = (name: string) =>
    page
      .getByRole("listitem")
      .filter({ has: page.locator("span", { hasText: new RegExp(`^#${name}$`) }) });

  // Rename harvst-1950 -> autumn-1950.
  const typoItem = tagRow("harvst-1950");
  await typoItem.getByText("Manage tag").click();
  await typoItem.getByLabel("New name for harvst-1950").fill("autumn-1950");
  await typoItem.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByText("Tag renamed.")).toBeVisible();
  await expect(tagRow("autumn-1950")).toBeVisible();

  // Merge autumn-1950 into harvest-1950 -> harvest-1950 now has 2 items.
  const autumnItem = tagRow("autumn-1950");
  await autumnItem.getByText("Manage tag").click();
  await autumnItem.getByLabel("Merge autumn-1950 into").selectOption({ label: "#harvest-1950" });
  await autumnItem.getByRole("button", { name: "Merge" }).click();
  await expect(page.getByText("Tags merged.")).toBeVisible();
  await expect(tagRow("autumn-1950")).toHaveCount(0);
  const harvestItem = tagRow("harvest-1950");
  await expect(harvestItem.getByRole("link", { name: "2 items" })).toBeVisible();

  // Delete scratch-tag -> tag disappears while photo2 remains intact.
  const scratchItem = tagRow("scratch-tag");
  await scratchItem.getByText("Manage tag").click();
  await scratchItem.getByRole("button", { name: "Delete tag" }).click();
  await expect(page.getByText("Tag deleted.")).toBeVisible();
  await expect(tagRow("scratch-tag")).toHaveCount(0);

  await page.goto(`/trees/${treeId}/media/${photo2Id}`);
  const photo2Info = page.locator("details", { has: page.locator('summary[aria-label="Info"]') });
  await photo2Info.locator('summary[aria-label="Info"]').click();
  await expect(photo2Info.getByRole("link", { name: "harvest-1950", exact: true })).toBeVisible();
  await expect(photo2Info.getByRole("link", { name: "scratch-tag", exact: true })).toHaveCount(0);

  // Viewer cannot access /tags (404).
  const viewerPage = viewerContext!.pages()[0] ?? (await viewerContext!.newPage());
  const resp = await viewerPage.goto(`/trees/${treeId}/tags`);
  expect(resp?.status()).toBe(404);
});

test("suggestion resolution emails the submitter when SMTP is configured", async () => {
  test.setTimeout(120_000);
  const viewerPage = viewerContext!.pages()[0] ?? (await viewerContext!.newPage());
  await viewerPage.goto(`/trees/${treeId}/suggestions`);
  await viewerPage.getByText("Suggest a correction").click();
  await viewerPage.getByLabel("What should change?").fill("Please confirm Oswin's middle initial.");
  await viewerPage.getByRole("button", { name: "Send suggestion" }).click();
  await viewerPage.waitForURL(/suggested=1/);

  await page.goto(`/trees/${treeId}/suggestions`);
  const card = page.locator("section", { hasText: "Open" });
  await card.getByLabel("Note (optional)").fill("Confirmed from the 1910 parish ledger.");
  await card.getByRole("button", { name: "Accept" }).click();
  await expect(page.locator("section", { hasText: "Resolved" })).toContainText(
    "Confirmed from the 1910 parish ledger.",
  );

  if (mailpitUp) {
    let matchedText: string | null = null;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !matchedText) {
      const search = await page.request.get(
        `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${SINGLE_USE_VIEWER.email}`)}`,
      );
      const { messages } = (await search.json()) as {
        messages: { ID: string; Subject: string }[];
      };
      const mail = messages.find((m) => /suggestion.*accepted/i.test(m.Subject));
      if (mail) {
        const detail = await page.request.get(`${MAILPIT}/api/v1/message/${mail.ID}`);
        const { Text } = (await detail.json()) as { Text: string };
        matchedText = Text;
      }
      if (!matchedText) await page.waitForTimeout(2_000);
    }
    expect(matchedText, "suggestion resolution email never arrived in Mailpit").toBeTruthy();
    expect(matchedText).toContain("Confirmed from the 1910 parish ledger.");
  }
});

test("search discloses the 50-result group cap and paginates per group", async () => {
  await page.goto(`/trees/import?target=${treeId}`);
  await page.locator('input[type="file"]').setInputFiles({
    name: "bramblewick-55.ged",
    mimeType: "text/plain",
    buffer: gedcomWithPeople(55, "Bramblewick"),
  });
  await page.getByRole("button", { name: /Import/i }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}`));

  await page.goto(`/trees/${treeId}/search?q=Bramblewick&scope=all`);
  await expect(
    page.getByRole("heading", { name: "People (showing first 50 of 55)" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "See all 55 people →" }).first().click();
  await page.waitForURL(/group=people/);
  await expect(page.getByText("Showing 1–50 of 55 people")).toBeVisible();
  await expect(page.getByText("Page 1 of 2")).toBeVisible();

  await page.getByRole("link", { name: "Next", exact: true }).click();
  await page.waitForURL(/page=2/);
  await expect(page.getByText("Showing 51–55 of 55 people")).toBeVisible();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();

  await page.getByRole("link", { name: "← All result groups" }).click();
  await expect(
    page.getByRole("heading", { name: "People (showing first 50 of 55)" }),
  ).toBeVisible();
});

test("audit log filters and paginates, and deleting an archive retains an instance event on System status", async () => {
  await page.goto(`/trees/${treeId}/settings/audit`);
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
  await expect(page.getByText(/Showing 1–\d+ of \d+ entries/)).toBeVisible();

  // Filter by category and search term.
  await page.getByLabel("Filter by category").selectOption("media");
  await page.getByLabel("Filter audit entries").fill("harvest-1950");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(page.locator("code", { hasText: "tag.merged" })).toBeVisible();
  await expect(page.getByText(/Merged tag “autumn-1950” into “harvest-1950”/)).toBeVisible();

  // Create and delete a throwaway archive; verify tree.deleted survives on /admin/status.
  const throwawayId = await createArchive(page, "Ephemeral Audit Archive");
  await page.goto(`/trees/${throwawayId}/people/new`);
  await page.getByLabel("Full name").fill("Transient Relative");
  await page.getByRole("button", { name: "Add person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}/);

  await page.goto(`/trees/${throwawayId}/settings`);
  await page.getByLabel("Archive name to confirm").fill("Ephemeral Audit Archive");
  await page.getByRole("button", { name: "Delete archive" }).click();
  await page.waitForURL(/\/trees$/);

  await page.goto("/admin/status");
  await expect(page.getByRole("heading", { name: "Recent instance events" })).toBeVisible();
  await expect(page.locator("code", { hasText: "tree.deleted" }).first()).toBeVisible();
  await expect(
    page.getByText(/Deleted archive “Ephemeral Audit Archive” \(1 person, 0 media\)/),
  ).toBeVisible();
});
