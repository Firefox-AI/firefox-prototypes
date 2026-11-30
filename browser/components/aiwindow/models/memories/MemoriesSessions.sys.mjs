/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { toAction } from "./MemoriesAction.sys.mjs";

/**
 * Cross-source sessionization for memory generation.
 *
 * `buildTemporalSessionBundles` merges history visits, searches, and chat messages into a
 * single timestamped event stream and groups them into sessions by gap and
 * maximum session length. A downstream LLM step processes one session at a
 * time, so the model sees browsing context and chat context that occurred
 * together in time as one bundle.
 *
 * Source IDs are tracked separately by sources (`history_source_ids` for
 * `url_hash` values, `conversation_source_ids` for `convId` values) so a
 * revocation hook can match the right kind of ID when the user deletes
 * history or a conversation.
 *
 * This function is pure: it does not read prefs. Callers gate via
 * `MemoriesManager.shouldEnableMemoriesFromSchedulers` and pass `[]` for
 * any disabled source:
 *   - both enabled  → cross-source sessions
 *   - history only  → history-only sessions
 *   - chat only     → chat-only sessions, time-bucketed by message timestamp
 *   - neither       → caller short-circuits before calling
 *
 */

const MS_PER_SEC = 1_000;
const MICROS_PER_MS = 1_000;

const DEFAULT_GAP_SEC = 900;
const DEFAULT_MAX_SESSION_SEC = 7_200;

const KIND_VISIT = "visit";
const KIND_SEARCH = "search";
const KIND_CHAT = "chat";

/**
 * Build per-session bundles from history rows and chat messages.
 *
 * A new session begins when either (a) the gap to the previous event
 * exceeds `gapSec`, or (b) the running session length exceeds
 * `maxSessionSec`. Visits, searches, and chat messages share the same
 * sessionization stream.
 *
 * @param {Array<object>} [history]
 *   Output of `getRecentHistory()`. Each row must carry `visitDateMicros`;
 *   may carry `urlHash`, `source` ("history"|"search"), `url`, `domain`,
 *   `title`, `frequencyPct`, `domainFrequencyPct`. Rows without a finite
 *   `visitDateMicros` are skipped.
 *
 * @param {Array<object>} [chats]
 *   Output of `getRecentChats()`. Each message must carry a finite
 *   `createdDate` (epoch ms number or Date) and a non-null `convId`;
 *   messages missing either are skipped. May carry `role`, `content`,
 *   `pageUrl`, `freshness_score`.
 *
 * @param {object} [opts]
 * @param {number} [opts.gapSec=900]
 *   Max allowed gap between consecutive events within one session, seconds.
 * @param {number} [opts.maxSessionSec=7200]
 *   Max total session length, seconds.
 *
 * @returns {Array<{
 *   session_id: number,
 *   session_start_ms: number,
 *   session_end_ms: number,
 *   visit_count: number,
 *   search_count: number,
 *   chat_count: number,
 *   total_view_time_ms: number,
 *   chats: Array<object>,
 *   history_rows: Array<object>,
 *   history_source_ids: Array<string|number>,
 *   conversation_source_ids: Array<string>,
 *   domains: Array<string>,
 *   titles: Array<string>,
 *   search_queries: Array<string>,
 * }>}
 *   Sessions in ascending start-time order. `history_source_ids`,
 *   `conversation_source_ids`, `domains`, `titles`, and `search_queries`
 *   are deduped. `visit_count` / `search_count` / `chat_count` are raw
 *   event tallies. `chats` keeps the raw user messages. `history_rows` keeps
 *   the input history rows (visits and searches) in time order; they are the
 *   same objects the caller passed in.
 */
export function buildTemporalSessionBundles(
  history = [],
  chats = [],
  opts = {}
) {
  const gapMs = (opts.gapSec ?? DEFAULT_GAP_SEC) * MS_PER_SEC;
  const maxSessionMs =
    (opts.maxSessionSec ?? DEFAULT_MAX_SESSION_SEC) * MS_PER_SEC;

  const events = [];

  for (const row of history) {
    if (!Number.isFinite(row.visitDateMicros)) {
      continue;
    }
    events.push({
      kind: row.source === "search" ? KIND_SEARCH : KIND_VISIT,
      timestampMs: Math.floor(row.visitDateMicros / MICROS_PER_MS),
      row,
    });
  }

  for (const msg of chats) {
    if (msg.convId == null) {
      continue;
    }
    const t = getMessageTimestampMs(msg);
    if (!Number.isFinite(t)) {
      continue;
    }
    events.push({ kind: KIND_CHAT, timestampMs: t, row: msg });
  }

  events.sort((a, b) => a.timestampMs - b.timestampMs);

  const sessions = [];
  let cur = null;

  for (const ev of events) {
    const t = ev.timestampMs;
    const needNew =
      cur === null ||
      t - cur._lastMs > gapMs ||
      t - cur.session_start_ms > maxSessionMs;

    if (needNew) {
      cur = {
        session_id: t,
        session_start_ms: t,
        session_end_ms: t,
        _lastMs: t,
        _urlHashes: new Set(),
        _convIds: new Set(),
        _domains: new Set(),
        _titles: new Set(),
        _queries: new Set(),
        _visitCount: 0,
        _searchCount: 0,
        _totalViewTimeMs: 0,
        chats: [],
        _historyRows: [],
      };
      sessions.push(cur);
    }

    const row = ev.row;
    if (ev.kind === KIND_VISIT) {
      cur._historyRows.push(row);
      cur._visitCount++;
      cur._totalViewTimeMs += row.totalViewTimeMs || 0;
      if (row.title) {
        cur._titles.add(row.title);
      }
      if (row.urlHash != null) {
        cur._urlHashes.add(row.urlHash);
      }
      if (row.domain) {
        cur._domains.add(row.domain);
      }
    } else if (ev.kind === KIND_SEARCH) {
      cur._historyRows.push(row);
      cur._searchCount++;
      const queryText = row.searchQuery || row.title;
      if (queryText) {
        cur._queries.add(queryText);
      }
      if (row.urlHash != null) {
        cur._urlHashes.add(row.urlHash);
      }
      if (row.domain) {
        cur._domains.add(row.domain);
      }
    } else {
      cur.chats.push(row);
      cur._convIds.add(row.convId);
    }

    cur.session_end_ms = t;
    cur._lastMs = t;
  }

  return sessions.map(s => ({
    session_id: s.session_id,
    session_start_ms: s.session_start_ms,
    session_end_ms: s.session_end_ms,
    visit_count: s._visitCount,
    search_count: s._searchCount,
    chat_count: s.chats.length,
    total_view_time_ms: s._totalViewTimeMs,
    chats: s.chats,
    history_rows: s._historyRows,
    history_source_ids: [...s._urlHashes],
    conversation_source_ids: [...s._convIds],
    domains: [...s._domains],
    titles: [...s._titles],
    search_queries: [...s._queries],
  }));
}

function getMessageTimestampMs(msg) {
  return typeof msg.createdDate === "number"
    ? msg.createdDate
    : (msg.createdDate?.getTime?.() ?? NaN);
}

/**
 * @typedef {object} ActivityRecord
 * @property {string} id Exact primary key from the owning store.
 * @property {number} anchorMs Caller-selected anchor in epoch milliseconds.
 */

/**
 * @typedef {object} ActivityRecords
 * @property {ActivityRecord[]} visits Selected Places visit records.
 * @property {ActivityRecord[]} interactions Selected Places interaction records.
 * @property {ActivityRecord[]} userMessages Selected ChatStore user messages.
 */

/**
 * @typedef {object} UseRef
 * @property {"places_visit" | "places_interaction" | "chat_message"} source_type
 *   Owning record type.
 * @property {string} id Exact primary key from that store.
 */

/** @typedef {ActivityRecord & UseRef} Use */

/**
 * Create one use per record, retaining any extra evidence supplied by the caller.
 *
 * @param {ActivityRecords} records The source records and linking context.
 * @returns {Use[]} Uses in visit, interaction, and message order.
 */
export function prepareUses({ visits, interactions, userMessages }) {
  const uses = [];
  for (const [source_type, records] of [
    ["places_visit", visits],
    ["places_interaction", interactions],
    ["chat_message", userMessages],
  ]) {
    for (const record of records) {
      if (
        typeof record.id !== "string" ||
        !record.id ||
        (source_type !== "chat_message" &&
          !/^(?:0|-?[1-9]\d*)$/.test(record.id))
      ) {
        throw new TypeError(`Invalid ${source_type} record key`);
      }
      if (!Number.isSafeInteger(record.anchorMs)) {
        throw new TypeError(`Invalid ${source_type} epoch millisecond anchor`);
      }
      uses.push({ ...record, source_type });
    }
  }
  return uses;
}

/**
 * @typedef {object} ActivityEdge
 * @property {UseRef} from First endpoint of the edge.
 * @property {UseRef} to Second endpoint of the edge.
 */

/**
 * @param {UseRef} ref The referenced use.
 * @returns {string} An index key for the typed reference.
 */
export function useKey({ source_type, id }) {
  return JSON.stringify([source_type, id]);
}

/**
 * @param {Use[]} uses The prepared activity.
 * @returns {Map<string, Use>} Uses indexed by their typed references.
 * @throws {TypeError} If a typed reference occurs more than once.
 */
function indexUses(uses) {
  const byKey = new Map();
  for (const use of uses) {
    const key = useKey(use);
    if (byKey.has(key)) {
      throw new TypeError(`Duplicate use ${key}`);
    }
    byKey.set(key, use);
  }
  return byKey;
}

/**
 * Find connected components of the supplied undirected edges.
 *
 * @param {Use[]} uses Prepared activity, including linking context.
 * @param {ActivityEdge[]} edges Links between uses.
 * @returns {{groups: UseRef[][], useToAssignedComponent: Map<string, string>}}
 *   Groups in first occurrence order and a map from each use key to its
 *   structural component's representative use key.
 * @throws {TypeError} If a use is duplicated or an endpoint is unknown.
 */
function connectedComponents(uses, edges) {
  const byKey = indexUses(uses);
  const parents = new Map();
  for (const key of byKey.keys()) {
    parents.set(key, key);
  }

  function findRoot(key) {
    let parent = parents.get(key);
    while (key !== parent) {
      const grandparent = parents.get(parent);
      parents.set(key, grandparent);
      key = grandparent;
      parent = parents.get(key);
    }
    return key;
  }

  for (const { from, to } of edges) {
    const fromKey = useKey(from);
    const toKey = useKey(to);
    if (!parents.has(fromKey) || !parents.has(toKey)) {
      throw new TypeError("An edge references an unknown use");
    }
    parents.set(findRoot(fromKey), findRoot(toKey));
  }

  const groups = new Map();
  for (const [key, { source_type, id }] of byKey) {
    const root = findRoot(key);
    parents.set(key, root);
    if (!groups.has(root)) {
      groups.set(root, []);
    }
    groups.get(root).push({ source_type, id });
  }
  return { groups: [...groups.values()], useToAssignedComponent: parents };
}

/**
 * @callback MergeSemanticGroups
 * @param {UseRef[][]} groups Read-only structural groups.
 * @param {Use[]} uses Read-only prepared activity and evidence.
 * @returns {UseRef[][]} Groups formed by combining whole structural groups.
 */

/**
 * Group activity by connectivity and optionally merge whole groups.
 *
 * @param {Use[]} uses Prepared activity, including linking context.
 * @param {ActivityEdge[]} edges Undirected links between uses.
 * @param {MergeSemanticGroups} [semanticMerge] Optional semantic merge.
 * @returns {UseRef[][]} Structural groups or the validated merge result.
 * @throws {TypeError} If uses, edges, or merge membership are invalid.
 */
export function groupUses(uses, edges, semanticMerge) {
  const { groups, useToAssignedComponent } = connectedComponents(uses, edges);
  if (semanticMerge === undefined) {
    return groups;
  }

  const mergedGroups = semanticMerge(groups, uses);
  validateSemanticMerge(mergedGroups, useToAssignedComponent);
  return mergedGroups;
}

/**
 * Check that the merge returns every use exactly once and keeps each original
 * structural component together. Multiple components can share an output group.
 *
 * @param {UseRef[][]} mergedGroups Groups returned by the semantic merge.
 * @param {Map<string, string>} useToAssignedComponent Maps each use key to its
 *   original component's representative use key. Entries are removed as uses
 *   are checked, so any remaining keys are omissions.
 * @throws {TypeError} If groups or their membership are invalid.
 */
function validateSemanticMerge(mergedGroups, useToAssignedComponent) {
  if (!Array.isArray(mergedGroups)) {
    throw new TypeError("The semantic merge must return an array of groups");
  }

  const componentToAssignedGroup = new Map();
  for (const [groupIndex, group] of mergedGroups.entries()) {
    if (!Array.isArray(group) || !group.length) {
      throw new TypeError("A group must be a nonempty array of use references");
    }
    for (const ref of group) {
      const key = useKey(ref);
      const component = useToAssignedComponent.get(key);
      if (!useToAssignedComponent.delete(key)) {
        throw new TypeError(
          `A group references an unknown or repeated use ${key}`
        );
      }
      if (
        componentToAssignedGroup.has(component) &&
        componentToAssignedGroup.get(component) !== groupIndex
      ) {
        throw new TypeError("The semantic merge splits a structural group");
      }
      componentToAssignedGroup.set(component, groupIndex);
    }
  }
  if (useToAssignedComponent.size) {
    throw new TypeError("The semantic merge omits uses");
  }
}

/**
 * @typedef {object} FinalizationDecision
 * @property {UseRef} ref Member to retain in the group.
 * @property {number} activeTimeMs Attributed active time in milliseconds.
 */

/**
 * @callback FinalizeActivity
 * @param {Use[]} members The resolved group members.
 * @returns {FinalizationDecision[]} The retained members and their attributed
 *   time. Each recorded measurement may be attributed at most once.
 */

/**
 * @typedef {object} FinalizedMember
 * @property {number} anchorMs Original member anchor in epoch milliseconds.
 * @property {number} activeTimeMs Attributed active time in milliseconds.
 * @property {import("./MemoriesAction.sys.mjs").Source} source
 *   Reference to the underlying record.
 */

/**
 * Apply member selection and time attribution without changing the partition.
 *
 * @param {UseRef[][]} groups The validated partition from `groupUses`.
 * @param {Use[]} uses The prepared activity.
 * @param {FinalizeActivity} policy Function that selects and attributes members.
 * @returns {FinalizedMember[][]} Ordered groups after dropping empty results.
 * @throws {TypeError} If a reference is invalid or attributed time is invalid.
 */
export function finalizeGroups(groups, uses, policy) {
  const byKey = indexUses(uses);
  const finalizedGroups = [];
  for (const group of groups) {
    const members = new Map();
    for (const ref of group) {
      const key = useKey(ref);
      const use = byKey.get(key);
      if (!use) {
        throw new TypeError(`A group references an unknown use ${key}`);
      }
      members.set(key, use);
    }

    const retained = new Map();
    for (const { ref, activeTimeMs } of policy([...members.values()])) {
      const key = useKey(ref);
      if (!members.has(key) || retained.has(key)) {
        throw new TypeError(
          `A policy retained a nonmember or repeated use ${key}`
        );
      }
      if (!Number.isSafeInteger(activeTimeMs) || activeTimeMs < 0) {
        throw new TypeError(`Invalid attributed active time for use ${key}`);
      }
      retained.set(key, activeTimeMs);
    }

    const finalized = [];
    for (const [key, { anchorMs, source_type, id }] of members) {
      if (retained.has(key)) {
        finalized.push({
          anchorMs,
          activeTimeMs: retained.get(key),
          source: { source_type, source_id: id },
        });
      }
    }
    if (finalized.length) {
      finalizedGroups.push(finalized);
    }
  }
  return finalizedGroups;
}

/**
 * @callback BuildActivityEdges
 * @param {Use[]} uses The prepared activity.
 * @returns {ActivityEdge[]} Links between uses.
 */

/**
 * Build Actions from recorded activity and caller-supplied grouping policies.
 *
 * @param {ActivityRecords} records The selected records and linking context.
 * @param {object} options The functions for each stage.
 * @param {BuildActivityEdges} options.buildEdges Edge construction.
 * @param {MergeSemanticGroups} [options.semanticMerge] Optional merge of structural groups.
 * @param {FinalizeActivity} options.finalizePolicy Member selection and time attribution.
 * @returns {import("./MemoriesAction.sys.mjs").Action[]} One Action per
 *   nonempty finalized group.
 */
export function buildSessions(
  records,
  { buildEdges, semanticMerge, finalizePolicy }
) {
  const uses = prepareUses(records);
  const groups = groupUses(uses, buildEdges(uses), semanticMerge);
  return finalizeGroups(groups, uses, finalizePolicy).map(toAction);
}
