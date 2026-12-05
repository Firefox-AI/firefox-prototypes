/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

describe("Smart actions toolbar local actions", () => {
  const page = useFeaturesWindow();
  const sandbox = useSandbox();
  let createAITab;

  beforeEach(() => {
    createAITab = sandbox.stub(AIWindow, "createAITab").resolves();
  });

  afterEach(async () => {
    await loadInTab(page.tab, "about:blank");
  });

  it("makes a Smart Page from a recipe", async () => {
    await loadInTab(page.tab, kindUrl("recipe"));
    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-recipe",
      "smart-actions-jump-recipe",
    ]);

    clickAction(page.win, "smart-actions-smart-page-recipe");

    await TestUtils.waitForCondition(
      () => createAITab.calledOnce,
      "Waiting for the Smart Page"
    );
    Assert.deepEqual(
      createAITab.firstCall.args,
      [page.win, [kindUrl("recipe")], "toolbar", undefined],
      "Makes a Smart Page from the recipe"
    );
  });

  it("doesn't start a second Smart Page while one is made", async () => {
    const { promise, resolve } = Promise.withResolvers();
    onTestFinished(resolve);
    createAITab.returns(promise);
    await loadInTab(page.tab, kindUrl("recipe"));
    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-recipe",
      "smart-actions-jump-recipe",
    ]);
    clickAction(page.win, "smart-actions-smart-page-recipe");
    await TestUtils.waitForCondition(() => createAITab.calledOnce);

    // Another tab loading redraws the toolbar with new actions.
    await page.openTab(newPageUrl(), { background: true });
    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-recipe",
      "smart-actions-jump-recipe",
    ]);
    clickAction(page.win, "smart-actions-smart-page-recipe");

    Assert.ok(createAITab.calledOnce, "Makes only the first Smart Page");
    resolve();
    await promise;
  });

  it("jumps to a recipe's first step", async () => {
    await loadInTab(page.tab, kindUrl("recipe"));
    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-recipe",
      "smart-actions-jump-recipe",
    ]);

    clickAction(page.win, "smart-actions-jump-recipe");

    await TestUtils.waitForCondition(
      () => page.tab.linkedBrowser.currentURI.ref == "steps",
      "Waiting to jump to the recipe's first step"
    );
    Assert.equal(
      page.win.document.activeElement,
      page.tab.linkedBrowser,
      "Keyboard focus continues on the page"
    );
  });

  it("jumps to a how-to's first step", async () => {
    await loadInTab(page.tab, kindUrl("how-to"));
    await waitForLocalActions(page.win, ["smart-actions-jump-steps"]);

    clickAction(page.win, "smart-actions-jump-steps");

    await TestUtils.waitForCondition(
      () => page.tab.linkedBrowser.currentURI.ref == "steps",
      "Waiting to jump to the how-to's first step"
    );
  });

  it("jumps to a recipe's first ingredient when its steps have no anchor", async () => {
    await loadInTab(page.tab, kindUrl("recipe-without-anchors"));
    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-recipe",
      "smart-actions-jump-recipe",
    ]);

    clickAction(page.win, "smart-actions-jump-recipe");

    await SpecialPowers.spawn(page.tab.linkedBrowser, [], () =>
      ContentTaskUtils.waitForCondition(
        () => content.scrollY > 0,
        "Waiting to scroll to the first ingredient"
      )
    );
  });

  it("watches a product's price with the condition filled in", async () => {
    const showCreateForm = sandbox.stub(MonitorPanel, "showCreateForm");
    await loadInTab(page.tab, kindUrl("product"));
    await waitForLocalActions(page.win, [
      ["smart-actions-watch-price", { price: "$129" }],
    ]);

    Assert.equal(
      page.win.document.querySelector(
        `#${TOOLBAR_ID} moz-button[data-l10n-id="smart-actions-watch-price"]`
      ).ariaHasPopup,
      "dialog",
      "The button says it opens a dialog"
    );

    clickAction(page.win, "smart-actions-watch-price");

    await TestUtils.waitForCondition(
      () => showCreateForm.calledOnce,
      "Waiting for the create form"
    );
    Assert.deepEqual(
      showCreateForm.firstCall.args,
      [
        page.win,
        {
          condition: await page.win.document.l10n.formatValue(
            "smart-actions-watch-price-condition",
            { price: "$129" }
          ),
        },
      ],
      "Fills in the price to watch for"
    );
  });

  it("watches a product without a currency for any lower price", async () => {
    await loadInTab(page.tab, kindUrl("no-currency"));

    await waitForLocalActions(page.win, ["smart-actions-watch-product"]);
  });

  it("watches a sold out product for when it's back", async () => {
    await loadInTab(page.tab, kindUrl("sold-out"));

    await waitForLocalActions(page.win, ["smart-actions-watch-restock"]);
  });

  it("plans and watches a trip", async () => {
    await loadInTab(page.tab, kindUrl("trip"));

    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-trip",
      ["smart-actions-watch-trip-price", { price: "$1,234" }],
    ]);
  });

  it("reads a package declaring a product too as a trip", async () => {
    await loadInTab(page.tab, kindUrl("package"));

    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-trip",
      ["smart-actions-watch-trip-price", { price: "$1,234" }],
    ]);
  });

  it("watches an upcoming event", async () => {
    await loadInTab(page.tab, kindUrl("event"));

    await waitForLocalActions(page.win, ["smart-actions-watch-event"]);
  });

  it("watches live coverage for new posts", async () => {
    await loadInTab(page.tab, kindUrl("live"));

    await waitForLocalActions(page.win, ["smart-actions-watch-live"]);
  });

  it("watches a profile page for new activity", async () => {
    await loadInTab(page.tab, kindUrl("profile-page"));

    await waitForLocalActions(page.win, ["smart-actions-watch-profile"]);
  });

  it("watches an Open Graph profile for new activity", async () => {
    await loadInTab(page.tab, kindUrl("og-profile"));

    await waitForLocalActions(page.win, ["smart-actions-watch-profile"]);
  });

  it("reads a price with a decimal comma", async () => {
    await loadInTab(page.tab, kindUrl("decimal-comma"));

    await waitForLocalActions(page.win, [
      ["smart-actions-watch-price", { price: "€1,299" }],
    ]);
  });

  it("doesn't read a price range as a price", async () => {
    await loadInTab(page.tab, kindUrl("price-range"));

    await waitForLocalActions(page.win, ["smart-actions-watch-product"]);
  });

  it("reads an Open Graph product subtype as a product", async () => {
    await loadInTab(page.tab, kindUrl("og-product-item"));

    await waitForLocalActions(page.win, [
      ["smart-actions-watch-price", { price: "$25" }],
    ]);
  });

  it("reads a ticket page declaring a product too as an event", async () => {
    await loadInTab(page.tab, kindUrl("ticket"));

    await waitForLocalActions(page.win, ["smart-actions-watch-event"]);
  });

  it("offers nothing for a page listing several recipes", async () => {
    await loadInTab(page.tab, kindUrl("two-recipes"));

    await readMetadata(page.tab);
    Assert.deepEqual(
      toolbarIds(page.win),
      SUGGEST,
      "Only the suggest button shows"
    );
  });

  it("offers nothing for metadata that isn't JSON", async () => {
    await loadInTab(page.tab, kindUrl("broken"));

    await readMetadata(page.tab);
    Assert.deepEqual(
      toolbarIds(page.win),
      SUGGEST,
      "Only the suggest button shows"
    );
  });
});
