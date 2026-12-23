/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

const { ModelAccounts } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/ModelAccounts.sys.mjs"
);
const { buildEngineForFeature } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/PromptLoader.sys.mjs"
);
const { getCurrentModelChoiceId, MODEL_FEATURES } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);

const ENABLED = "browser.smartwindow.accounts.enabled";
const controller = new AbortController();
const { signal } = controller;
const tools = [
  {
    type: "function",
    function: { name: "search", parameters: { type: "object" } },
  },
];
const args = [
  { role: "system", content: "Instructions" },
  { role: "user", content: "Hi" },
];

add_setup(function () {
  Services.prefs.setBoolPref(ENABLED, true);
  registerCleanupFunction(async () => {
    await ModelAccounts.disconnect("anthropic");
    await ModelAccounts.disconnect("openai");
    Services.prefs.clearUserPref(ENABLED);
    Services.prefs.clearUserPref("browser.smartwindow.accounts.hostId");
    sinon.restore();
  });
});

function stream(...events) {
  return new Response(
    events.map(event => "data: " + JSON.stringify(event) + "\r\n\r\n").join("")
  );
}

add_task(async function test_claude_session() {
  const original = getCurrentModelChoiceId();
  const stub = sinon.stub(Cu.getGlobalForObject(ModelAccounts), "fetch");
  stub.onFirstCall().resolves(
    Response.json({
      data: [
        { id: "claude-one", display_name: "One" },
        { id: "claude-two", display_name: "Two" },
      ],
    })
  );
  stub.onSecondCall().resolves(
    stream(
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", name: "search", id: "call1" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: "{}" },
      },
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: { output_tokens: 3 },
      },
      { type: "message_stop" }
    )
  );
  stub.onThirdCall().resolves(stream({ type: "error" }));
  try {
    await ModelAccounts.connect("anthropic", { apiKey: "test-key", signal });
    Assert.equal(getCurrentModelChoiceId(), original);
    ModelAccounts.select("anthropic:claude-two");
    Assert.equal(getCurrentModelChoiceId(), "anthropic:claude-two");
    const { engine } = await buildEngineForFeature(MODEL_FEATURES.CHAT);
    const [chunk] = await Array.fromAsync(
      engine.runWithGenerator({ args, tools, signal })
    );
    Assert.equal(chunk.toolCalls[0].function.name, "search");
    Assert.equal(chunk.usage.completion_tokens, 3);
    const [url, options] = stub.secondCall.args;
    Assert.equal(url, "https://api.anthropic.com/v1/messages");
    Assert.equal(options.headers.Authorization, "Bearer test-key");
    Assert.equal(options.redirect, "error");
    const data = JSON.parse(options.body);
    Assert.equal(data.model, "claude-two");
    Assert.equal(data.system, "Instructions");
    Assert.deepEqual(data.messages, [args[1]]);
    Assert.equal(
      Services.prefs.getStringPref("browser.smartwindow.apiKey", ""),
      ""
    );
    await Assert.rejects(
      Array.fromAsync(engine.runWithGenerator({ args })),
      /stream failed/
    );
    await ModelAccounts.disconnect("anthropic");
    Assert.equal(getCurrentModelChoiceId(), original);
    await Assert.rejects(
      Array.fromAsync(engine.runWithGenerator({ args })),
      /Abort/
    );
    await Assert.rejects(
      buildEngineForFeature(MODEL_FEATURES.CHAT, {
        modelChoiceIdOverride: "anthropic:claude-two",
      }),
      /Reconnect/
    );
    Assert.equal(stub.callCount, 3);
  } finally {
    stub.restore();
  }
});

add_task(async function test_failed_connection_keeps_current_model() {
  const original = getCurrentModelChoiceId();
  const stub = sinon
    .stub(Cu.getGlobalForObject(ModelAccounts), "fetch")
    .resolves(new Response("", { status: 401 }));
  try {
    await Assert.rejects(
      ModelAccounts.connect("anthropic", { apiKey: "invalid", signal }),
      /401/
    );
    Assert.equal(getCurrentModelChoiceId(), original);
    Assert.ok(!ModelAccounts.isConnected("anthropic"));
  } finally {
    stub.restore();
  }
});

add_task(
  { skip_if: () => Services.appinfo.OS === "WINNT" },
  async function test_claude_cli_profile() {
    const name = "MOZ_SMARTWINDOW_ANT_CLI";
    const original = Services.env.get(name);
    const file = PathUtils.join(PathUtils.profileDir, "ant");
    await IOUtils.writeUTF8(
      file,
      `#!/bin/sh
echo "$*" >> "$0.calls"
if [ "$2" = "print-credentials" ]; then
  echo workspace-token
fi
`
    );
    await IOUtils.setPermissions(file, 0o700);
    const stub = sinon
      .stub(Cu.getGlobalForObject(ModelAccounts), "fetch")
      .resolves(
        Response.json({ data: [{ id: "claude-test", display_name: "Test" }] })
      );
    try {
      Services.env.set(name, file);
      await ModelAccounts.connect("anthropic", { signal });
      Assert.equal(
        stub.firstCall.args[1].headers.Authorization,
        "Bearer workspace-token"
      );
      await ModelAccounts.disconnect("anthropic");
      Assert.deepEqual(
        (await IOUtils.readUTF8(file + ".calls")).trim().split("\n"),
        [
          "auth login --profile firefox-smart-window",
          "auth print-credentials --access-token --profile firefox-smart-window",
          "auth logout --profile firefox-smart-window",
        ]
      );
    } finally {
      stub.restore();
      Services.env.set(name, original);
    }
  }
);

add_task(async function test_openai_rejected_grant_does_not_reopen_sign_in() {
  const stub = sinon.stub(Cu.getGlobalForObject(ModelAccounts), "fetch");
  stub.callsFake(() =>
    Response.json({ error: "invalid_grant" }, { status: 400 })
  );
  const callbacks = [];
  try {
    await Assert.rejects(
      ModelAccounts.connect("openai", {
        signal,
        openTab(url) {
          const query = new URL(url).searchParams;
          const redirect = new URL(query.get("redirect_uri"));
          redirect.searchParams.set("state", query.get("state"));
          redirect.searchParams.set("client_id", "issued");
          redirect.searchParams.set("code", "code-" + callbacks.length);
          callbacks.push(fetch(redirect.href));
        },
      }),
      /exchange-invalid_grant/
    );
    await Promise.all(callbacks);
    Assert.equal(callbacks.length, 1);
    Assert.equal(stub.callCount, 1);
    Assert.ok(!ModelAccounts.isConnected("openai"));
  } finally {
    stub.restore();
  }
});

add_task(async function test_openai_sign_in_and_stream() {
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
  const encode = bytes => ChromeUtils.base64URLEncode(bytes, { pad: false });
  const encoder = new TextEncoder();
  const segment = value => encode(encoder.encode(JSON.stringify(value)));
  let query;
  let identity;
  const stub = sinon.stub(Cu.getGlobalForObject(ModelAccounts), "fetch");
  stub.callsFake(async (url, options) => {
    switch (url) {
      case "https://auth.openai.com/api/accounts/oauth/token": {
        Assert.equal(options.headers.Accept, "application/json");
        Assert.equal(
          options.headers["Content-Type"],
          "application/x-www-form-urlencoded"
        );
        Assert.equal(options.body.get("client_id"), "issued");
        Assert.equal(
          options.body.get("redirect_uri"),
          query.get("redirect_uri")
        );
        const verifier = options.body.get("code_verifier");
        Assert.equal(
          encode(
            await crypto.subtle.digest("SHA-256", encoder.encode(verifier))
          ),
          query.get("code_challenge")
        );
        const jwt =
          segment({ kid: "test", alg: "RS256" }) +
          "." +
          segment({
            iss: "https://auth.openai.com",
            sub: "subject",
            nonce: query.get("nonce"),
            exp: Date.now() / 1000 + 3600,
            ...identity,
          });
        const signature = await crypto.subtle.sign(
          "RSASSA-PKCS1-v1_5",
          key.privateKey,
          encoder.encode(jwt)
        );
        return Response.json({
          id_token: jwt + "." + encode(signature),
          access_token: "access",
          refresh_token: "refresh",
          token_type: "Bearer",
          scope: query.get("scope"),
          expires_in: 3600,
        });
      }
      case "https://auth.openai.com/.well-known/jwks.json":
        return Response.json({ keys: [{ ...jwk, kid: "test" }] });
      case "https://api.openai.com/v1/models":
        return Response.json({
          models: [
            { slug: "hidden", visibility: "hide", display_name: "Hidden" },
            { slug: "test-model", visibility: "list", display_name: "Test" },
          ],
        });
      case "https://api.openai.com/v1/responses": {
        const data = JSON.parse(options.body);
        Assert.equal(data.store, false);
        Assert.equal(data.stream, true);
        Assert.equal(data.model, "test-model");
        Assert.equal(options.headers.Authorization, "Bearer access");
        Assert.deepEqual(data.input, args);
        return stream(
          { type: "response.output_text.delta", delta: "Hello" },
          {
            type: "response.completed",
            response: { output: [], usage: { output_tokens: 1 } },
          }
        );
      }
      case "https://auth.openai.com/api/accounts/oauth/revoke":
        Assert.equal(options.body.get("token"), "refresh");
        return new Response("");
      default:
        throw new Error("Unexpected endpoint");
    }
  });
  async function connect(claims) {
    identity = claims;
    let callback;
    try {
      await ModelAccounts.connect("openai", {
        signal,
        openTab(url) {
          query = new URL(url).searchParams;
          Assert.equal(query.get("client_id"), "dynamic_agent_client");
          const redirect = query.get("redirect_uri");
          callback = (async () => {
            const rejected = await fetch(redirect + "?state=wrong");
            Assert.equal(rejected.status, 400);
            await fetch(
              redirect +
                "?client_id=issued&code=test&state=" +
                query.get("state")
            );
          })();
        },
      });
    } finally {
      await callback;
    }
  }
  try {
    for (const claims of [
      { aud: ["other"] },
      { aud: ["issued", "other"] },
      { aud: ["other"], azp: "issued" },
      { aud: ["issued", "other"], azp: "other" },
      { aud: ["issued"], azp: "other" },
    ]) {
      await Assert.rejects(connect(claims), /identity-audience/);
      Assert.ok(!ModelAccounts.isConnected("openai"));
    }
    await Assert.rejects(
      connect({ aud: "issued", nonce: "wrong" }),
      /identity-nonce/
    );
    await Assert.rejects(connect({ aud: "issued", exp: 0 }), /identity-expiry/);
    await connect({ aud: "issued" });
    await ModelAccounts.disconnect("openai");
    await connect({ aud: ["other", "issued"], azp: "issued" });
    await ModelAccounts.disconnect("openai");
    await connect({ aud: ["issued"], azp: "issued" });
    Assert.deepEqual(Object.keys(ModelAccounts.choices), ["openai:test-model"]);
    ModelAccounts.select("openai:test-model");
    const { engine } = await buildEngineForFeature(MODEL_FEATURES.CHAT);
    const chunks = await Array.fromAsync(
      engine.runWithGenerator({ args, tools, signal })
    );
    Assert.equal(chunks[0].text, "Hello");
    Assert.equal(chunks.at(-1).finishReason, "stop");
  } finally {
    await ModelAccounts.disconnect("openai");
    stub.restore();
  }
});
