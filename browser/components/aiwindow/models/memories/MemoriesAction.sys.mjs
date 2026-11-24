/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * @typedef {object} Source
 * @property {"places_visit" | "places_interaction" | "chat_message"} source_type
 *   Kind of record referenced.
 * @property {string} source_id
 *   Exact store primary key. Places keys are canonical decimal strings.
 */

/**
 * @typedef {object} Action
 * @property {number} started_at
 *   Earliest member anchor in epoch milliseconds.
 * @property {number} ended_at
 *   Latest member anchor in epoch milliseconds.
 * @property {number} time_spent
 *   Sum of attributed active time in milliseconds. Places interactions record
 *   view time. Visit and chat message records have no duration of their own.
 * @property {Source[]} sources
 *   Distinct source references in first-occurrence order.
 */

/**
 * Project a finalized group of activity into an Action.
 *
 * @param {Iterable<{anchorMs: number, activeTimeMs: number, source: Source}>} members
 *   Finalized members with integer millisecond anchors and nonnegative
 *   attributed durations in integer milliseconds.
 * @returns {Action} The projected group.
 * @throws {RangeError} If the group is empty.
 */
export function toAction(members) {
  let startedAt = Infinity;
  let endedAt = -Infinity;
  let timeSpent = 0;
  const sources = [];
  const seenSources = new Set();

  for (const { anchorMs, activeTimeMs, source } of members) {
    startedAt = Math.min(startedAt, anchorMs);
    endedAt = Math.max(endedAt, anchorMs);
    timeSpent += activeTimeMs;

    const { source_type, source_id } = source;
    const key = `${source_type}:${source_id}`;
    if (!seenSources.has(key)) {
      seenSources.add(key);
      sources.push({ source_type, source_id });
    }
  }

  if (!sources.length) {
    throw new RangeError("An Action requires at least one finalized member");
  }

  return {
    started_at: startedAt,
    ended_at: endedAt,
    time_spent: timeSpent,
    sources,
  };
}
