import { expect, test, type Page } from "@playwright/test";

import {
  createArchive,
  createInvite,
  login,
  OWNER,
  pickPerson,
  registerViaInvite,
  SAMPLE_GEDCOM,
} from "./helpers";

/**
 * Import provenance, duplicates review, and manual person merge.
 * The manual "Wilhelmina Fairweather" collides with the GEDCOM's, so the import
 * flags a duplicate pair and the merge consolidates it. A second import with a
 * malformed line exercises Settings → Imports warnings, profile provenance,
 * profile "Merge with…" for differently-spelled records, and role/public checks.
 * All data fictional.
 */
test.describe.configure({ mode: "serial" });

const WARNING_GEDCOM = `0 HEAD
1 SOUR CousinTree
2 NAME Cousin Research Export
1 GEDC
2 VERS 5.5.1
1 CHAR UTF-8
not a valid gedcom line
0 @I1@ INDI
1 NAME Bill /Fairweather/
1 SEX M
1 BIRT
2 DATE 1927
0 TRLR
`;

let page: Page;
let treeId: string;
let wilhelminaId: string;
let mergedWilliamId: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, OWNER.email, OWNER.password);
  treeId = await createArchive(page, "Merge Lab Archive");
});

test.afterAll(async () => {
  await page.close();
});

test("GEDCOM import into an EXISTING archive flags duplicates", async () => {
  await page.goto(`/trees/${treeId}/people/new`);
  await page.getByLabel("Full name").fill("Wilhelmina Fairweather");
  await page.locator('input[name="birthYear"]').fill("1901");
  await page.getByRole("button", { name: "Add person" }).click();
  await page.waitForURL(/\/people\/[0-9a-f-]{36}/);

  await page.goto("/trees/import");
  await page.locator('input[name="file"]').setInputFiles({
    name: "fairweather.ged",
    mimeType: "text/plain",
    buffer: Buffer.from(SAMPLE_GEDCOM, "utf-8"),
  });
  await page.locator('select[name="target"]').selectOption(treeId);
  await page.getByRole("button", { name: "Import" }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}\\?imported=1`));
  await expect(page.getByText(/GEDCOM import complete: 3 people/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Review possible duplicates" })).toBeVisible();
});

test("People page links to Duplicates and pairs show source labels", async () => {
  await page.goto(`/trees/${treeId}/people?scope=all`);
  const dupLink = page.getByRole("link", { name: "Duplicates", exact: true });
  await expect(dupLink).toBeVisible();
  await dupLink.click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/duplicates`));

  await expect(page.getByRole("heading", { name: "Possible duplicates" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Wilhelmina Fairweather/ })).toHaveCount(2);
  await expect(page.getByText("added manually")).toBeVisible();
  await expect(page.getByText("from fairweather.ged")).toBeVisible();
  await expect(page.getByRole("link", { name: "Compare & merge" })).toBeVisible();
});

test("merging consolidates the pair, shows sources, and preserves provenance", async () => {
  await page.goto(`/trees/${treeId}/duplicates`);
  await page.getByRole("link", { name: "Compare & merge" }).click();
  await page.waitForURL(/\/merge\//);

  await expect(page.getByRole("heading", { name: "Merge people" })).toBeVisible();
  await expect(page.getByText("Added manually")).toBeVisible();
  await expect(page.getByText("Imported from fairweather.ged")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Carried over automatically" })).toBeVisible();
  await page.locator('input[name="confirm"]').fill("MERGE");
  await page.getByRole("button", { name: /^Merge .* into / }).click();
  await page.waitForURL(/\/people\/([0-9a-f-]{36})\?merged=1/);
  wilhelminaId = page.url().match(/\/people\/([0-9a-f-]{36})/)![1]!;
  await expect(page.getByText(/Merge complete — relationships, media tags/)).toBeVisible();

  // Admin sees linked provenance on the merged survivor regardless of direction.
  await expect(page.getByRole("link", { name: "fairweather.ged" })).toBeVisible();

  // The survivor holds the imported family regardless of merge direction.
  await expect(page.getByRole("link", { name: /Bartholomew Fairweather/ }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /Clementine Fairweather/ }).first()).toBeVisible();

  await page.goto(`/trees/${treeId}/people?scope=all`);
  await expect(page.getByRole("link", { name: /Wilhelmina Fairweather/ })).toHaveCount(1);

  await page.goto(`/trees/${treeId}/duplicates`);
  await expect(page.getByText(/No possible duplicates found\./)).toBeVisible();
});

test("GEDCOM export download reflects the merged archive", async () => {
  const response = await page.request.get(`/api/trees/${treeId}/gedcom`);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/plain");
  expect(response.headers()["content-disposition"]).toContain("attachment");

  const gedcom = await response.text();
  expect(gedcom).toContain("0 HEAD");
  expect(gedcom.trimEnd().endsWith("0 TRLR")).toBe(true);
  // Three living people after the merge; the merged-away record is excluded.
  expect(gedcom.match(/^0 @I\d+@ INDI$/gm)).toHaveLength(3);
  expect(gedcom.match(/Wilhelmina/g)).toHaveLength(1);
  expect(gedcom).toContain("Bartholomew");
});

test("import with warnings links to Settings -> Imports with full details", async () => {
  await page.goto(`/trees/${treeId}/settings`);
  await expect(page.getByText("1 GEDCOM import recorded.")).toBeVisible();
  await page.getByRole("link", { name: "Import GEDCOM" }).click();
  await page.waitForURL(new RegExp(`/trees/import\\?target=${treeId}`));
  await expect(page.locator('select[name="target"]')).toHaveValue(treeId);

  await page.locator('input[name="file"]').setInputFiles({
    name: "cousin-notes.ged",
    mimeType: "text/plain",
    buffer: Buffer.from(WARNING_GEDCOM, "utf-8"),
  });
  await page.getByRole("button", { name: "Import" }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}\\?imported=1.*warn=1`));
  await expect(page.getByText(/1 warning recorded/)).toBeVisible();

  await page.getByRole("link", { name: "view warnings" }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/settings/imports\\?source=`));

  await expect(page.getByRole("heading", { name: "Imports", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "cousin-notes.ged" })).toBeVisible();
  await expect(page.getByText("Cousin Research Export · GEDCOM 5.5.1")).toBeVisible();
  await expect(page.getByText(/Skipped malformed line 7: not a valid gedcom line/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "fairweather.ged" })).toBeVisible();
  await expect(page.getByText(/Imported .* by Smoke Owner/).first()).toBeVisible();

  await page.goto(`/trees/${treeId}/settings`);
  await expect(
    page.getByText("2 GEDCOM imports recorded, with 1 warning across 1 file."),
  ).toBeVisible();
});

test("manual merge via profile Merge with... combines differently-spelled people", async () => {
  await page.goto(`/trees/${treeId}/people/new`);
  await page.getByLabel("Full name").fill("William Fairweather");
  await page.locator('input[name="birthYear"]').fill("1927");
  await page.getByRole("button", { name: "Add person" }).click();
  await page.waitForURL(/\/people\/([0-9a-f-]{36})/);
  mergedWilliamId = page.url().match(/\/people\/([0-9a-f-]{36})/)![1]!;

  // Different spellings ("William" vs "Bill") are not flagged automatically.
  await page.goto(`/trees/${treeId}/duplicates`);
  await expect(page.getByText(/No possible duplicates found\./)).toBeVisible();

  await page.goto(`/trees/${treeId}/people/${mergedWilliamId}`);
  await page.getByText("Merge with…").click();
  await pickPerson(page.getByLabel("Person to merge with"), "Bill Fairweather");
  await page.getByRole("button", { name: "Compare & merge" }).click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/people/${mergedWilliamId}/merge/`));

  await expect(page.getByText("Added manually")).toBeVisible();
  await expect(page.getByText("Imported from cousin-notes.ged")).toBeVisible();
  await page.locator('input[name="confirm"]').fill("MERGE");
  await page
    .getByRole("button", { name: /^Merge Bill Fairweather into William Fairweather/ })
    .click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/people/${mergedWilliamId}\\?merged=1`));

  await expect(page.getByText(/Bill Fairweather \(also known as\)/)).toBeVisible();
  const provenanceLink = page.getByRole("link", { name: "cousin-notes.ged" });
  await expect(provenanceLink).toBeVisible();
  await provenanceLink.click();
  await page.waitForURL(new RegExp(`/trees/${treeId}/settings/imports\\?source=`));
});

test("roles and public mode enforce Imports/Duplicates access and hide importer info", async ({
  browser,
}) => {
  const token = await createInvite(page, treeId, "viewer");
  const viewerContext = await registerViaInvite(
    browser,
    token,
    {
      name: "Merge Viewer",
      email: "merge-viewer@example.test",
      password: "merge-viewer-password",
    },
    treeId,
  );
  const viewerPage = await viewerContext.newPage();

  try {
    expect((await viewerPage.goto(`/trees/${treeId}/settings/imports`))?.status()).toBe(404);
    expect((await viewerPage.goto(`/trees/${treeId}/duplicates`))?.status()).toBe(404);
    expect(
      (
        await viewerPage.goto(`/trees/${treeId}/people/${mergedWilliamId}/merge/${wilhelminaId}`)
      )?.status(),
    ).toBe(404);

    await viewerPage.goto(`/trees/${treeId}/people?scope=all`);
    await expect(viewerPage.getByRole("link", { name: "Duplicates", exact: true })).toHaveCount(0);

    await viewerPage.goto(`/trees/${treeId}/people/${mergedWilliamId}`);
    await expect(viewerPage.getByText("Merge with…")).toHaveCount(0);
    await expect(viewerPage.getByText(/Merged from cousin-notes\.ged/)).toBeVisible();
    await expect(viewerPage.getByRole("link", { name: "cousin-notes.ged" })).toHaveCount(0);
  } finally {
    await viewerContext.close();
  }

  // Enable public read-only mode and verify anonymous access & privacy.
  await page.goto(`/trees/${treeId}/settings`);
  await page.getByLabel("Make this archive publicly viewable").check();
  await page.getByRole("button", { name: "Save public access" }).click();
  await expect(page.getByText("This archive is currently public.")).toBeVisible();

  const anonContext = await browser.newContext();
  const anonPage = await anonContext.newPage();
  try {
    expect((await anonPage.goto(`/trees/${treeId}/settings/imports`))?.status()).toBe(404);
    expect((await anonPage.goto(`/trees/${treeId}/duplicates`))?.status()).toBe(404);
    expect(
      (
        await anonPage.goto(`/trees/${treeId}/people/${mergedWilliamId}/merge/${wilhelminaId}`)
      )?.status(),
    ).toBe(404);

    await anonPage.goto(`/trees/${treeId}/people/${mergedWilliamId}`);
    await expect(anonPage.getByText("Merge with…")).toHaveCount(0);
    await expect(anonPage.getByText(/Merged from cousin-notes\.ged/)).toBeVisible();
    await expect(anonPage.getByRole("link", { name: "cousin-notes.ged" })).toHaveCount(0);
    await expect(anonPage.getByText(OWNER.email)).toHaveCount(0);
    await expect(anonPage.getByText(OWNER.name)).toHaveCount(0);
  } finally {
    await anonContext.close();
  }
});
