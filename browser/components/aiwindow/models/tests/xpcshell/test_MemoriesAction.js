/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { toAction } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/memories/MemoriesAction.sys.mjs"
);

add_task(function test_singleton_action() {
  const source = { source_type: "chat_message", source_id: "message-id" };
  const anchorMs = 1_700_000_000_000;

  Assert.deepEqual(toAction([{ anchorMs, activeTimeMs: 0, source }]), {
    started_at: anchorMs,
    ended_at: anchorMs,
    time_spent: 0,
    sources: [source],
  });
});

add_task(function test_action_from_finalized_members() {
  const visit = { source_type: "places_visit", source_id: "9007199254740993" };
  const interaction = {
    source_type: "places_interaction",
    source_id: "9007199254740993",
  };
  const chat = { source_type: "chat_message", source_id: "message-id" };
  const startMs = 1_700_000_000_000;
  const endMs = startMs + 10_000;

  function* members() {
    yield { anchorMs: endMs, activeTimeMs: 500, source: visit };
    yield { anchorMs: startMs, activeTimeMs: 2_000, source: interaction };
    yield { anchorMs: startMs + 1, activeTimeMs: 0, source: chat };
    yield { anchorMs: endMs, activeTimeMs: 0, source: { ...visit } };
  }

  Assert.deepEqual(toAction(members()), {
    started_at: startMs,
    ended_at: endMs,
    time_spent: 2_500,
    sources: [visit, interaction, chat],
  });
});

add_task(function test_empty_group_is_rejected() {
  Assert.throws(() => toAction([]), /requires at least one finalized member/);
});
