/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

describe("Smart actions toolbar compare", () => {
  const page = useFeaturesWindow();
  const sandbox = useSandbox();
  let createAITab;

  beforeEach(() => {
    createAITab = sandbox.stub(AIWindow, "createAITab").resolves();
  });

  afterEach(async () => {
    await loadInTab(page.tab, "about:blank");
  });

  it("compares the recipes open in the window", async () => {
    await loadInTab(page.tab, kindUrl("recipe"));
    // Read before it's in the background, which keeps it from being read.
    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-recipe",
      "smart-actions-jump-recipe",
    ]);
    await page.openTab(kindUrl("recipe-without-anchors"));
    await waitForLocalActions(page.win, [
      ["smart-actions-compare", { count: 2 }],
      "smart-actions-jump-recipe",
    ]);

    clickAction(page.win, "smart-actions-compare");

    await TestUtils.waitForCondition(
      () => createAITab.calledOnce,
      "Waiting for the Smart Page"
    );
    Assert.deepEqual(
      createAITab.firstCall.args[1].toSorted(),
      [kindUrl("recipe"), kindUrl("recipe-without-anchors")].toSorted(),
      "Compares both recipes"
    );
  });

  it("watches and compares places to stay", async () => {
    await loadInTab(page.tab, kindUrl("stay"));
    await waitForLocalActions(page.win, ["smart-actions-watch-stay"]);
    // In front, so its metadata is read without background throttling.
    await page.openTab(`${kindUrl("stay")}&other`);
    await waitForLocalActions(page.win, [
      ["smart-actions-compare", { count: 2 }],
      "smart-actions-watch-stay",
    ]);

    await BrowserTestUtils.switchTab(page.win.gBrowser, page.tab);

    await waitForLocalActions(page.win, [
      ["smart-actions-compare", { count: 2 }],
      "smart-actions-watch-stay",
    ]);
  });

  it("names the other tab's brand", async () => {
    await loadInTab(page.tab, kindUrl("brand-example"));
    await waitForLocalActions(page.win, ["smart-actions-watch-product"]);
    await page.openTab(kindUrl("brand-test1"));
    await waitForLocalActions(page.win, [
      ["smart-actions-compare-with", { name: "Example" }],
      "smart-actions-watch-product",
    ]);
    await BrowserTestUtils.switchTab(page.win.gBrowser, page.tab);
    await waitForLocalActions(page.win, [
      ["smart-actions-compare-with", { name: "Test1" }],
      "smart-actions-watch-product",
    ]);
  });

  it("names the first word of another product of the same brand", async () => {
    await loadInTab(page.tab, kindUrl("brand-example"));
    await waitForLocalActions(page.win, ["smart-actions-watch-product"]);
    await page.openTab(kindUrl("brand-example-stockpot"));

    // Its name starts with the brand, which is left out.
    await waitForLocalActions(page.win, [
      ["smart-actions-compare-with", { name: "Soup" }],
      "smart-actions-watch-product",
    ]);
    await BrowserTestUtils.switchTab(page.win.gBrowser, page.tab);
    await waitForLocalActions(page.win, [
      ["smart-actions-compare-with", { name: "Stockpot" }],
      "smart-actions-watch-product",
    ]);
  });

  it("names a page that only has Open Graph tags by its site", async () => {
    await loadInTab(page.tab, kindUrl("brand-test1"));
    await waitForLocalActions(page.win, ["smart-actions-watch-product"]);
    await page.openTab(kindUrl("og-product"));

    await waitForLocalActions(page.win, [
      ["smart-actions-compare-with", { name: "Test1" }],
      ["smart-actions-watch-price", { price: "$399" }],
    ]);
    await BrowserTestUtils.switchTab(page.win.gBrowser, page.tab);
    await waitForLocalActions(page.win, [
      ["smart-actions-compare-with", { name: "Example" }],
      "smart-actions-watch-product",
    ]);
  });

  it("names the other tab's site when its page names nothing", async () => {
    await loadInTab(page.tab, kindUrl("unnamed-product"));
    await waitForLocalActions(page.win, ["smart-actions-watch-product"]);
    await page.openTab(
      kindUrl("unnamed-product").replace("://example.com", "://example.org")
    );

    await waitForLocalActions(page.win, [
      ["smart-actions-compare-with", { name: "example.com" }],
      "smart-actions-watch-product",
    ]);
  });

  it("keeps the focus on an action that moves", async () => {
    const other = await page.openTab(kindUrl("no-currency"));
    await page.openTab(kindUrl("product"));
    const watch = [["smart-actions-watch-price", { price: "$129" }]];
    await waitForLocalActions(page.win, [
      ["smart-actions-compare", { count: 2 }],
      ...watch,
    ]);
    page.win.document
      .querySelector(
        `#${TOOLBAR_ID} [data-l10n-id="smart-actions-watch-price"]`
      )
      .focus();

    BrowserTestUtils.removeTab(other, { skipSessionStore: true });
    await waitForLocalActions(page.win, watch);

    Assert.equal(
      page.win.document.activeElement.getAttribute("data-l10n-id"),
      "smart-actions-watch-price",
      "The watch action keeps the focus on its new button"
    );
    // A focused toolbar button keeps vsync running after the test.
    page.win.gBrowser.selectedBrowser.focus();
  });
});
