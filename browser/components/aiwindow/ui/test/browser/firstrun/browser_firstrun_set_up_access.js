/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PREF_CHATS = "browser.smartwindow.memories.generateFromConversation";
const PREF_CONSENT_TIME = "browser.smartwindow.tos.consentTime";
const PREF_BROWSING = "browser.smartwindow.memories.generateFromHistory";
const PREF_COMPLETED = "browser.smartwindow.firstrun.hasCompleted";
const PREF_DEFAULT_WINDOW = "browser.smartwindow.isDefaultWindow";

describe("getting access from a classic window", () => {
  const sandbox = useSandbox();
  useTelemetry();

  describe("before first run completes", () => {
    usePrefs([
      ["browser.smartwindow.firstrun.modelChoice", ""],
      [PREF_CONSENT_TIME, 0],
      [PREF_COMPLETED, false],
      [PREF_DEFAULT_WINDOW, false],
      [PREF_BROWSING, true],
      [PREF_CHATS, true],
    ]);

    it("saves the choices and completes first run when accepting", async () => {
      sandbox.stub(AuthProvider, "maybeSignIn").resolves(true);
      const { access, screen } = await openSetup();
      await chooseMemories(screen, "browsing");

      screen.querySelector("button.primary").click();

      Assert.ok(await access, "The feature can run");
      Assert.ok(
        !document.documentElement.hasAttribute("ai-window"),
        "The window stays classic"
      );
      Assert.greater(
        Services.prefs.getIntPref(PREF_CONSENT_TIME),
        0,
        "Accepting is recorded"
      );
      Assert.deepEqual(
        [PREF_COMPLETED, PREF_BROWSING, PREF_CHATS, PREF_DEFAULT_WINDOW].map(
          pref => Services.prefs.getBoolPref(pref)
        ),
        [true, true, false, false],
        "First run is complete with the choices made"
      );
      const [{ extra }] = Glean.smartWindow.onboardingComplete.testGetValue();
      Assert.deepEqual(
        extra,
        {
          memory_source: "memories-browsing",
          model: "4",
          setdefault_source: "",
          trigger: "test",
        },
        "Completing first run is recorded with the choices"
      );
    });

    it("changes nothing when declining", async () => {
      const signIn = sandbox.stub(AuthProvider, "maybeSignIn");
      const { access, screen } = await openSetup();
      await chooseMemories(screen, "none");

      screen.querySelector("button.secondary").click();

      Assert.ok(!(await access), "The feature can't run");
      Assert.ok(!signIn.called, "Access isn't asked for");
      Assert.equal(
        Services.prefs.getIntPref(PREF_CONSENT_TIME),
        0,
        "Accepting isn't recorded"
      );
      Assert.deepEqual(
        [PREF_COMPLETED, PREF_BROWSING, PREF_CHATS].map(pref =>
          Services.prefs.getBoolPref(pref)
        ),
        [false, true, true],
        "First run and its choices stay as they were"
      );
    });

    it("leaves first run incomplete when access is refused", async () => {
      sandbox.stub(AuthProvider, "maybeSignIn").resolves(false);
      const { access, screen } = await openSetup();

      screen.querySelector("button.primary").click();

      Assert.ok(!(await access), "The feature can't run");
      Assert.ok(
        !Services.prefs.getBoolPref(PREF_COMPLETED),
        "First run stays incomplete"
      );
    });
  });

  describe("after first run completes", () => {
    usePrefs([[PREF_COMPLETED, true]]);

    it("doesn't ask again", async () => {
      sandbox.stub(AuthProvider, "maybeSignIn").resolves(true);

      const access = await AIWindow.setUpAccess(gBrowser.selectedBrowser, {
        title: "Compare your desks",
        trigger: "test",
      });

      Assert.ok(access, "The feature can run");
      Assert.ok(!gDialogBox.isOpen, "No screen is shown");
    });
  });
});

/**
 * Asks for access and waits for the setup screen.
 *
 * @returns {Promise<{access: Promise<boolean>, screen: Document}>} What asking
 *   resolves to, and the screen.
 */
async function openSetup() {
  const access = AIWindow.setUpAccess(gBrowser.selectedBrowser, {
    title: "Compare your desks",
    trigger: "test",
  });
  const screen = await TestUtils.waitForCondition(() => {
    const page = gDialogBox.dialog?._frame?.contentDocument;
    return (
      page?.querySelector("smartwindow-setup-choices")?.selected &&
      page.querySelector("button.primary") &&
      page
    );
  }, "Waiting for the setup screen");
  return { access, screen };
}

/**
 * Picks how Smart Window learns from the setup screen's dropdown.
 *
 * @param {Document} screen
 * @param {string} choice - The option's value.
 */
async function chooseMemories(screen, choice) {
  const choices = screen.querySelector("smartwindow-setup-choices");
  await choices.updateComplete;
  const select = choices.shadowRoot.querySelector("smartwindow-option-select");
  await select.updateComplete;
  select.shadowRoot.querySelector(`[data-value=${choice}]`).click();
  await TestUtils.waitForTick();
}
