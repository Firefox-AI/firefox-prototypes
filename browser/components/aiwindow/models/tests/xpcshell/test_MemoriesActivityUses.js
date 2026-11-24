/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { buildSessions, prepareUses, groupUses, finalizeGroups } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/memories/MemoriesSessions.sys.mjs"
  );
const { toAction } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/memories/MemoriesAction.sys.mjs"
);

add_task(function test_prepare_uses_preserves_record_keys_and_evidence() {
  const visit = {
    id: "9007199254740993",
    anchorMs: 1_000,
    url: "https://example.com",
    isRedirect: true,
  };
  const repeatedVisit = { ...visit, id: "9007199254740994", anchorMs: 2_000 };
  const interaction = { id: visit.id, anchorMs: 1_000, totalViewTimeMs: 500 };
  const message = { id: "message-id", anchorMs: 3_000 };

  Assert.deepEqual(
    prepareUses({
      visits: [visit, repeatedVisit],
      interactions: [interaction],
      userMessages: [message],
    }),
    [
      { ...visit, source_type: "places_visit" },
      { ...repeatedVisit, source_type: "places_visit" },
      { ...interaction, source_type: "places_interaction" },
      { ...message, source_type: "chat_message" },
    ]
  );
  Assert.ok(!Object.hasOwn(visit, "source_type"), "Input record is preserved");
});

add_task(function test_prepare_uses_rejects_numeric_store_key() {
  Assert.throws(
    () =>
      prepareUses({
        visits: [{ id: 42, anchorMs: 1_000 }],
        interactions: [],
        userMessages: [],
      }),
    /Invalid places_visit record key/
  );
});

const VISIT = { source_type: "places_visit", id: "42" };
const REDIRECT = { source_type: "places_visit", id: "43" };
const INTERACTION = { source_type: "places_interaction", id: "42" };
const CHAT = { source_type: "chat_message", id: "message-id" };

const graph = {
  uses: [
    { ...VISIT, anchorMs: 1_000 },
    { ...REDIRECT, anchorMs: 2_000, isRedirect: true },
    { ...INTERACTION, anchorMs: 3_000, totalViewTimeMs: 700 },
    { ...CHAT, anchorMs: 4_000 },
  ],
  edges: [
    { from: VISIT, to: REDIRECT },
    { from: REDIRECT, to: INTERACTION },
  ],
};
const groups = [[CHAT], [INTERACTION, REDIRECT, VISIT]];

add_task(function test_group_uses_forms_connected_components() {
  const expected = [[VISIT, REDIRECT, INTERACTION], [CHAT]];
  Assert.deepEqual(groupUses(graph.uses, graph.edges), expected);
  const reversedEdges = graph.edges
    .toReversed()
    .map(({ from, to }) => ({ from: to, to: from }));
  Assert.deepEqual(
    groupUses(graph.uses, [...reversedEdges, ...graph.edges]),
    expected
  );
  Assert.deepEqual(groupUses(graph.uses, []), [
    [VISIT],
    [REDIRECT],
    [INTERACTION],
    [CHAT],
  ]);
});

add_task(function test_group_uses_rejects_unknown_edge_endpoints() {
  const unknown = { ...VISIT, id: "44" };
  Assert.throws(
    () =>
      groupUses(graph.uses, [{ from: VISIT, to: unknown }], () => {
        throw new Error("Semantic merge must run only after edge validation");
      }),
    /edge references an unknown use/
  );
});

add_task(function test_group_uses_passes_structural_groups_to_semantic_merge() {
  const result = groupUses(graph.uses, graph.edges, (components, uses) => {
    Assert.deepEqual(components, [[VISIT, REDIRECT, INTERACTION], [CHAT]]);
    Assert.deepEqual(uses, graph.uses);
    return [[...components[1], ...components[0]]];
  });
  Assert.deepEqual(result, [[CHAT, VISIT, REDIRECT, INTERACTION]]);
});

add_task(function test_group_uses_rejects_invalid_semantic_membership() {
  const unknown = { ...VISIT, id: "44" };
  for (const [result, error] of [
    [[[VISIT, REDIRECT, INTERACTION]], /omits uses/],
    [[[VISIT, REDIRECT, INTERACTION, CHAT, CHAT]], /repeated use/],
    [
      [[VISIT, REDIRECT, INTERACTION, CHAT, unknown]],
      /unknown or repeated use/,
    ],
    [[[VISIT], [REDIRECT, INTERACTION, CHAT]], /splits a structural group/],
    [[[VISIT, REDIRECT, INTERACTION, CHAT], []], /nonempty array/],
  ]) {
    Assert.throws(
      () => groupUses(graph.uses, graph.edges, () => result),
      error
    );
  }
});

add_task(function test_finalize_groups_applies_policy_after_partitioning() {
  const withoutRedirect = finalizeGroups(groups, graph.uses, members =>
    members
      .filter(
        member => !member.isRedirect && member.source_type !== "chat_message"
      )
      .reverse()
      .map(ref => ({ ref, activeTimeMs: ref.totalViewTimeMs ?? 0 }))
  );
  Assert.deepEqual(withoutRedirect, [
    [
      {
        anchorMs: 3_000,
        activeTimeMs: 700,
        source: { source_type: "places_interaction", source_id: "42" },
      },
      {
        anchorMs: 1_000,
        activeTimeMs: 0,
        source: { source_type: "places_visit", source_id: "42" },
      },
    ],
  ]);

  const withRedirect = finalizeGroups(groups, graph.uses, members =>
    members.map(ref => ({ ref, activeTimeMs: 0 }))
  );
  Assert.deepEqual(
    withRedirect.map(group => group.map(member => member.anchorMs)),
    [[4_000], [3_000, 2_000, 1_000]]
  );
  Assert.deepEqual(
    withRedirect.map(group => group.map(member => member.activeTimeMs)),
    [[0], [0, 0, 0]]
  );
});

add_task(function test_finalize_groups_rejects_invalid_policy_decisions() {
  const decision = { ref: CHAT, activeTimeMs: 0 };
  for (const [decisions, error] of [
    [[{ ...decision, ref: VISIT }], /nonmember/],
    [[decision, decision], /repeated use/],
    [[{ ...decision, activeTimeMs: -1 }], /Invalid attributed active time/],
  ]) {
    Assert.throws(
      () => finalizeGroups(groups, graph.uses, () => decisions),
      error
    );
  }
});

add_task(function test_build_sessions_matches_explicit_stages() {
  const records = {
    visits: [
      { id: VISIT.id, anchorMs: 1_000 },
      { id: REDIRECT.id, anchorMs: 2_000, isRedirect: true },
    ],
    interactions: [
      { id: INTERACTION.id, anchorMs: 3_000, totalViewTimeMs: 700 },
    ],
    userMessages: [{ id: CHAT.id, anchorMs: 4_000 }],
  };
  const options = {
    buildEdges(uses) {
      Assert.deepEqual(uses, graph.uses);
      return graph.edges;
    },
    finalizePolicy: members =>
      members
        .filter(member => !member.isRedirect)
        .map(ref => ({ ref, activeTimeMs: ref.totalViewTimeMs ?? 0 })),
  };

  const uses = prepareUses(records);
  const structuralGroups = groupUses(uses, options.buildEdges(uses));
  const structuralActions = buildSessions(records, options);
  Assert.deepEqual(
    structuralActions,
    finalizeGroups(structuralGroups, uses, options.finalizePolicy).map(toAction)
  );
  Assert.deepEqual(structuralActions, [
    {
      started_at: 1_000,
      ended_at: 3_000,
      time_spent: 700,
      sources: [
        { source_type: "places_visit", source_id: VISIT.id },
        { source_type: "places_interaction", source_id: INTERACTION.id },
      ],
    },
    {
      started_at: 4_000,
      ended_at: 4_000,
      time_spent: 0,
      sources: [{ source_type: "chat_message", source_id: CHAT.id }],
    },
  ]);

  const semanticMerge = components => [components.flat()];
  const mergedGroups = groupUses(uses, options.buildEdges(uses), semanticMerge);
  const mergedActions = buildSessions(records, { ...options, semanticMerge });
  Assert.deepEqual(
    mergedActions,
    finalizeGroups(mergedGroups, uses, options.finalizePolicy).map(toAction)
  );
  Assert.deepEqual(mergedActions, [
    {
      started_at: 1_000,
      ended_at: 4_000,
      time_spent: 700,
      sources: [
        { source_type: "places_visit", source_id: VISIT.id },
        { source_type: "places_interaction", source_id: INTERACTION.id },
        { source_type: "chat_message", source_id: CHAT.id },
      ],
    },
  ]);
  Assert.deepEqual(
    buildSessions(records, { ...options, finalizePolicy: () => [] }),
    [],
    "A policy that retains no members produces no Actions"
  );
});
