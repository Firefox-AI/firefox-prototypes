/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

Services.scriptloader.loadSubScript(
  new URL("head_smart_window.js", gTestPath).href,
  this
);

requestLongerTimeout(3);

const { AUTO_MODEL_CHOICE_ID } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs"
);

function getModelRadio(doc, value) {
  return [
    ...doc.getElementById("modelSelection").querySelectorAll("moz-radio"),
  ].find(radio => radio.value === value);
}

describe("Smart Window model selection", () => {
  let doc, win;

  beforeEach(async function setup() {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.preferences.aiControls", true],
        ["browser.smartwindow.enabled", true],
        ["browser.smartwindow.tos.consentTime", 1770830464],
      ],
    });
  });

  afterEach(async () => {
    BrowserTestUtils.removeTab(gBrowser.selectedTab);

    // Clean up prefs that changed by tests
    Services.prefs.clearUserPref("browser.smartwindow.apiKey");
    Services.prefs.clearUserPref("browser.smartwindow.firstrun.modelChoice");
    Services.prefs.clearUserPref("browser.smartwindow.model");
    Services.prefs.clearUserPref("browser.smartwindow.customEndpoint");
    Services.prefs.clearUserPref(
      "browser.smartwindow.firstrun.singlePageWithAutoModel"
    );

    await SpecialPowers.popPrefEnv();
  });

  it("offers ChatGPT models after returning from the sign-in tab", async () => {
    const { ModelAccounts } = ChromeUtils.importESModule(
      "moz-src:///browser/components/aiwindow/models/ModelAccounts.sys.mjs"
    );
    const { sinon } = ChromeUtils.importESModule(
      "resource://testing-common/Sinon.sys.mjs"
    );
    await SpecialPowers.pushPrefEnv({
      set: [
        [
          "browser.smartwindow.accounts.hostId",
          "urn:uuid:" + crypto.randomUUID(),
        ],
        ["browser.smartwindow.firstrun.modelChoice", "2"],
      ],
    });
    ({ doc } = await openSmartWindowPanel());
    const accounts = doc.getElementById("smartWindowAccounts");
    await accounts.updateComplete;
    const find = name =>
      accounts.shadowRoot.querySelector(
        `[data-l10n-id="smart-window-accounts-${name}"]`
      );
    const key = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"]
    );
    const jwk = await crypto.subtle.exportKey("jwk", key.publicKey);
    const encoder = new TextEncoder();
    const encode = bytes => ChromeUtils.base64URLEncode(bytes, { pad: false });
    const part = data => encode(encoder.encode(JSON.stringify(data)));
    const sandbox = sinon.createSandbox();
    const addTab = gBrowser.addTab.bind(gBrowser);
    let query;
    let denied = true;
    sandbox.stub(gBrowser, "addTab").callsFake((url, options) => {
      if (!url?.startsWith("https://auth.openai.com/api/accounts/authorize?")) {
        return addTab(url, options);
      }
      const previous = query;
      query = new URL(url).searchParams;
      const redirect = new URL(query.get("redirect_uri"));
      redirect.searchParams.set("state", query.get("state"));
      if (denied) {
        redirect.searchParams.set("error", "access_denied");
      } else if (query.get("client_id") === "issued") {
        Assert.ok(!query.has("agent_name_hint"));
        Assert.equal(
          query.get("ext_agent_host_id"),
          previous.get("ext_agent_host_id")
        );
        for (const field of ["nonce", "state", "code_challenge"]) {
          Assert.notEqual(query.get(field), previous.get(field));
        }
        redirect.searchParams.set("code", "fresh");
      } else {
        redirect.searchParams.set("client_id", "issued");
        redirect.searchParams.set("code", "test");
      }
      return addTab(redirect.href, options);
    });
    const stub = sandbox
      .stub(Cu.getGlobalForObject(ModelAccounts), "fetch")
      .callThrough();
    const token = stub.withArgs(
      "https://auth.openai.com/api/accounts/oauth/token"
    );
    token
      .onFirstCall()
      .resolves(new Response("private error", { status: 403 }));
    token
      .onSecondCall()
      .resolves(
        Response.json(
          { error: { code: "invalid_client", message: "private error" } },
          { status: 400 }
        )
      );
    token
      .onCall(3)
      .resolves(Response.json({ error: "invalid_grant" }, { status: 400 }));
    token.callsFake(async () => {
      const jwt =
        part({ kid: "test", alg: "RS256" }) +
        "." +
        part({
          iss: "https://auth.openai.com",
          aud: ["issued"],
          sub: "subject",
          nonce: query.get("nonce"),
          exp: Date.now() / 1000 + 3600,
        });
      const signature = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        key.privateKey,
        encoder.encode(jwt)
      );
      return Response.json({
        id_token: jwt + "." + encode(signature),
        access_token: "test",
        token_type: "Bearer",
        scope: query.get("scope"),
        expires_in: 3600,
      });
    });
    stub
      .withArgs("https://auth.openai.com/.well-known/jwks.json")
      .callsFake(() => Response.json({ keys: [{ ...jwk, kid: "test" }] }));
    const catalog = stub.withArgs("https://api.openai.com/v1/models");
    catalog.onFirstCall().resolves(Response.json({ models: [] }));
    catalog.onSecondCall().resolves(
      Response.json({
        models: [
          { slug: "gpt-test.1", visibility: "list", display_name: "GPT Test" },
        ],
      })
    );
    async function signIn() {
      const settingsTab = gBrowser.selectedTab;
      find("sign-in-openai").click();
      await TestUtils.waitForCondition(() => !accounts.busy);
      Assert.equal(gBrowser.selectedTab, settingsTab);
    }
    try {
      await signIn();
      Assert.ok(BrowserTestUtils.isVisible(find("openai-permission-error")));
      Assert.ok(!ModelAccounts.isConnected("openai"));
      denied = false;
      await signIn();
      const error = find("openai-sign-in-error");
      await TestUtils.waitForCondition(() =>
        error.textContent.includes("ChatGPT")
      );
      const status = error.closest('[role="status"]');
      Assert.ok(BrowserTestUtils.isVisible(status.querySelector("bdi")));
      Assert.ok(status.textContent.includes("exchange-403"));
      Assert.ok(!status.textContent.includes("$code"));
      Assert.ok(!status.textContent.includes("private error"));
      await signIn();
      Assert.ok(status.textContent.includes("exchange-invalid_client"));
      Assert.ok(!status.textContent.includes("private error"));
      await signIn();
      Assert.ok(BrowserTestUtils.isVisible(find("openai-models-error")));
      Assert.ok(!status.querySelector("bdi"));
      Assert.ok(!ModelAccounts.isConnected("openai"));
      await signIn();
      Assert.equal(token.callCount, 4);
      Assert.ok(BrowserTestUtils.isVisible(find("openai-retry")));
      Assert.ok(BrowserTestUtils.isVisible(find("sign-in-openai")));
      Assert.ok(!ModelAccounts.isConnected("openai"));
      await signIn();
      Assert.equal(token.callCount, 5);
      const retry = token.lastCall.args[1].body;
      Assert.equal(retry.get("client_id"), "issued");
      Assert.equal(retry.get("code"), "fresh");
      Assert.equal(retry.get("redirect_uri"), query.get("redirect_uri"));
      Assert.ok(!find("sign-in-openai"));
      Assert.ok(BrowserTestUtils.isVisible(find("disconnect-openai")));
      const choice = "openai:gpt-test.1";
      await TestUtils.waitForCondition(() => getModelRadio(doc, choice));
      Assert.ok(getModelRadio(doc, "2").checked);
      Assert.ok(BrowserTestUtils.isVisible(getModelRadio(doc, choice)));
      getModelRadio(doc, choice).click();
      await TestUtils.waitForCondition(
        () => getModelRadio(doc, choice).checked
      );
      Assert.equal(ModelAccounts.defaultChoice, choice);
      find("disconnect-openai").click();
      await TestUtils.waitForCondition(() => getModelRadio(doc, "2").checked);
      Assert.ok(!getModelRadio(doc, choice));
    } finally {
      sandbox.restore();
      await ModelAccounts.disconnect("openai");
      await SpecialPowers.popPrefEnv();
    }
  });

  it("keeps Auto selected on sign-in and lets users switch between account models and presets", async () => {
    const { ModelAccounts } = ChromeUtils.importESModule(
      "moz-src:///browser/components/aiwindow/models/ModelAccounts.sys.mjs"
    );
    const { sinon } = ChromeUtils.importESModule(
      "resource://testing-common/Sinon.sys.mjs"
    );
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.smartwindow.firstrun.singlePageWithAutoModel", true],
        ["browser.smartwindow.firstrun.modelChoice", AUTO_MODEL_CHOICE_ID],
      ],
    });
    ({ doc } = await openSmartWindowPanel());
    const accounts = doc.getElementById("smartWindowAccounts");
    await accounts.updateComplete;
    const button = name =>
      accounts.shadowRoot.querySelector(
        `[data-l10n-id="smart-window-accounts-${name}"]`
      );
    const group = doc.getElementById("modelSelection");
    Assert.ok(BrowserTestUtils.isVisible(button("sign-in-openai")));
    Assert.ok(BrowserTestUtils.isVisible(button("sign-in-anthropic")));
    const stub = sinon
      .stub(Cu.getGlobalForObject(ModelAccounts), "fetch")
      .callThrough();
    stub.withArgs("https://api.anthropic.com/v1/models").resolves(
      Response.json({
        data: [
          { id: "claude-test", display_name: "Test Claude" },
          { id: "claude-other", display_name: "Other Claude" },
        ],
      })
    );
    try {
      accounts.keyInput.value = "fake-key";
      button("use-key").click();
      await TestUtils.waitForCondition(() => !accounts.busy);
      Assert.equal(accounts.status, "smart-window-accounts-connected");
      const first = "anthropic:claude-test";
      const second = "anthropic:claude-other";
      await TestUtils.waitForCondition(() => getModelRadio(doc, second));
      Assert.equal(
        group.value,
        AUTO_MODEL_CHOICE_ID,
        "Signing in preserves Auto"
      );
      Assert.equal(ModelAccounts.defaultChoice, null);
      Assert.ok(BrowserTestUtils.isVisible(getModelRadio(doc, first)));
      Assert.ok(BrowserTestUtils.isVisible(getModelRadio(doc, second)));
      Assert.ok(!accounts.shadowRoot.querySelector("moz-select"));

      const choose = async id => {
        getModelRadio(doc, id).click();
        await TestUtils.waitForCondition(
          () => group.value === id && getModelRadio(doc, id).checked
        );
        Assert.equal(
          [...group.querySelectorAll("moz-radio")].filter(r => r.checked)
            .length,
          1
        );
      };
      await choose(first);
      Assert.equal(ModelAccounts.defaultChoice, first);
      await choose("2");
      Assert.equal(ModelAccounts.defaultChoice, null);
      await choose(second);
      Assert.equal(ModelAccounts.defaultChoice, second);
      await choose(AUTO_MODEL_CHOICE_ID);
      Assert.equal(ModelAccounts.defaultChoice, null);
      Assert.ok(ModelAccounts.isConnected("anthropic"));
      await choose(first);
      Assert.equal(
        Services.prefs.getStringPref(
          "browser.smartwindow.firstrun.modelChoice"
        ),
        AUTO_MODEL_CHOICE_ID
      );
      Assert.ok(
        stub.withArgs("https://api.anthropic.com/v1/models").calledOnce
      );

      button("disconnect-anthropic").click();
      await TestUtils.waitForCondition(
        () => getModelRadio(doc, AUTO_MODEL_CHOICE_ID).checked
      );
      Assert.ok(!getModelRadio(doc, first));
      Assert.ok(!getModelRadio(doc, second));
      Assert.equal(accounts.keyInput.value, "");
    } finally {
      stub.restore();
      await ModelAccounts.disconnect("anthropic");
      await SpecialPowers.popPrefEnv();
    }
  });

  it("selects model from onboarding choice", async () => {
    await SpecialPowers.pushPrefEnv({
      set: [["browser.smartwindow.firstrun.modelChoice", "2"]],
    });

    ({ doc, win } = await openSmartWindowPanel());

    const modelSelection = doc.getElementById("modelSelection");
    Assert.equal(
      modelSelection.value,
      "2",
      "Model from onboarding choice is selected"
    );
  });

  it("shows model selection with no model selected, then selects a model", async () => {
    await SpecialPowers.pushPrefEnv({
      set: [["browser.smartwindow.firstrun.singlePageWithAutoModel", false]],
    });
    ({ doc, win } = await openSmartWindowPanel());

    const modelSelection = doc.getElementById("modelSelection");
    Assert.ok(modelSelection, "Model selection exists");
    Assert.ok(
      BrowserTestUtils.isVisible(modelSelection),
      "Model selection is visible"
    );
    Assert.equal(
      modelSelection.value,
      null,
      "No radio is selected if user didn't select model choices"
    );

    await assertRadioGroupAccessibleName(modelSelection);

    const fastRadio = doc.querySelector(
      'moz-radio[data-l10n-id="smart-window-model-fast-v2"]'
    );
    fastRadio.click();

    await TestUtils.waitForCondition(
      () =>
        Services.prefs.getStringPref(
          "browser.smartwindow.firstrun.modelChoice",
          ""
        ) === "1",
      "Waiting for model pref to be saved"
    );

    Assert.equal(
      Services.prefs.getStringPref("browser.smartwindow.firstrun.modelChoice"),
      "1",
      "Model pref is saved"
    );

    fastRadio.focus();
    EventUtils.synthesizeKey("KEY_ArrowDown", {}, win);

    await TestUtils.waitForCondition(
      () =>
        Services.prefs.getStringPref(
          "browser.smartwindow.firstrun.modelChoice",
          ""
        ) === "2",
      "Waiting for model pref to be saved via keyboard"
    );

    Assert.equal(
      Services.prefs.getStringPref("browser.smartwindow.firstrun.modelChoice"),
      "2",
      "Model pref is saved via keyboard"
    );
  });

  it("hides the Auto model option when the pref is off, and shows it once the pref is flipped", async () => {
    await SpecialPowers.pushPrefEnv({
      set: [["browser.smartwindow.firstrun.singlePageWithAutoModel", false]],
    });
    ({ doc, win } = await openSmartWindowPanel());

    Assert.ok(
      !getModelRadio(doc, AUTO_MODEL_CHOICE_ID),
      "Auto model option is hidden with the pref off"
    );

    Services.prefs.setBoolPref(
      "browser.smartwindow.firstrun.singlePageWithAutoModel",
      true
    );

    await BrowserTestUtils.waitForMutationCondition(
      doc.body,
      { childList: true, subtree: true },
      () => getModelRadio(doc, AUTO_MODEL_CHOICE_ID)
    );
    Assert.ok(true, "Auto model option appears when the pref is turned on");
  });

  describe("with the Auto model enabled", () => {
    beforeEach(async () => {
      Services.fog.testResetFOG();
      await SpecialPowers.pushPrefEnv({
        set: [["browser.smartwindow.firstrun.singlePageWithAutoModel", true]],
      });
    });

    afterEach(async () => {
      await SpecialPowers.popPrefEnv();
    });

    it("shows Auto first and saves it", async () => {
      ({ doc, win } = await openSmartWindowPanel());

      const modelSelection = doc.getElementById("modelSelection");
      await modelSelection.updateComplete;
      Assert.deepEqual(
        [...modelSelection.querySelectorAll("moz-radio")].map(r => r.value),
        [AUTO_MODEL_CHOICE_ID, "2", "3", "1", "0"],
        "Models are shown as Auto, Qwen, Mistral, Gemini, then Custom"
      );

      const firstRadio = modelSelection.querySelector("moz-radio");

      firstRadio.inputEl.scrollIntoView();
      EventUtils.synthesizeMouseAtCenter(firstRadio.inputEl, {}, win);

      await TestUtils.waitForCondition(
        () =>
          Services.prefs.getStringPref(
            "browser.smartwindow.firstrun.modelChoice",
            ""
          ) === AUTO_MODEL_CHOICE_ID,
        "Waiting for Auto model choice to be saved"
      );
      Assert.equal(
        modelSelection.value,
        AUTO_MODEL_CHOICE_ID,
        "Auto model is selected"
      );

      const events = Glean.smartWindow.settingsModel.testGetValue();
      Assert.equal(events.length, 1, "One settingsModel event was recorded");
      Assert.equal(
        events[0].extra.new_model,
        "auto",
        "Auto model is reported as auto"
      );
    });

    it("switches between Auto and Custom", async () => {
      await SpecialPowers.pushPrefEnv({
        set: [
          ["browser.smartwindow.firstrun.modelChoice", AUTO_MODEL_CHOICE_ID],
        ],
      });

      ({ doc, win } = await openSmartWindowPanel());

      const modelSelection = doc.getElementById("modelSelection");
      Assert.equal(
        modelSelection.value,
        AUTO_MODEL_CHOICE_ID,
        "Auto model is selected"
      );

      const customModelName = await selectCustomModel(doc);
      Assert.equal(modelSelection.value, "0", "Custom is selected");
      Assert.ok(
        BrowserTestUtils.isVisible(customModelName),
        "Custom model fields are shown"
      );
      Assert.equal(
        Services.prefs.getStringPref(
          "browser.smartwindow.firstrun.modelChoice"
        ),
        AUTO_MODEL_CHOICE_ID,
        "Auto model choice is kept until Custom is saved"
      );

      const autoRadio = getModelRadio(doc, AUTO_MODEL_CHOICE_ID);
      autoRadio.inputEl.scrollIntoView();
      EventUtils.synthesizeMouseAtCenter(autoRadio.inputEl, {}, win);

      await BrowserTestUtils.waitForMutationCondition(
        doc.body,
        { attributes: true, childList: true, subtree: true },
        () => !BrowserTestUtils.isVisible(doc.getElementById("customModelName"))
      );
      Assert.equal(
        modelSelection.value,
        AUTO_MODEL_CHOICE_ID,
        "Auto model is selected again"
      );

      const events = Glean.smartWindow.settingsModel.testGetValue();
      Assert.equal(
        events.at(-1).extra.previous_model,
        "auto",
        "Previous Auto model is reported as auto"
      );
    });
  });
});
