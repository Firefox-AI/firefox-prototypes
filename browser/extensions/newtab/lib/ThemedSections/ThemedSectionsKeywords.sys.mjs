/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const TOPICS = [
  {
    label: { broad: "travel", specific: "paris" },
    words: [
      "paris",
      "louvre",
      "eiffel",
      "montmartre",
      "versailles",
      "le marais",
      "notre dame",
      "champs elysees",
      "champs élysées",
      "sacre coeur",
      "orsay",
      "cdg",
    ],
  },
  {
    label: { broad: "cooking", specific: "pasta" },
    words: [
      "pasta",
      "spaghetti",
      "carbonara",
      "cacio e pepe",
      "lasagna",
      "lasagne",
      "penne",
      "rigatoni",
      "fettuccine",
      "linguine",
      "ravioli",
      "gnocchi",
      "bucatini",
      "amatriciana",
      "bolognese",
      "tagliatelle",
      "orecchiette",
      "macaroni",
      "tortellini",
      "pappardelle",
    ],
  },
  {
    label: { broad: "shopping", specific: "sneakers" },
    words: [
      "sneaker",
      "running shoe",
      "tennis shoe",
      "court trainers",
      "retro trainers",
      "air force 1",
      "air max",
      "nmd",
      "yeezy",
      "converse",
      "new balance",
    ],
  },
];

const escapeWord = word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const MATCHERS = TOPICS.map(({ label, words }) => ({
  label,
  pattern: new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${words.map(escapeWord).join("|")})`,
    "giu"
  ),
}));

/**
 * @param {{title?: string, href?: string}} page
 */
function pageText({ title, href }) {
  let address = "";
  try {
    const { hostname, pathname } = new URL(href);
    address = decodeURIComponent(`${hostname}${pathname}`);
  } catch {}
  return `${title ?? ""} ${address}`;
}

/**
 * Finds the shipped topic for a page or search that has no shipped label, from
 * the words in its title and address, or in the search itself.
 *
 * @param {{title?: string, href?: string, query?: string}} entry
 * @returns {{broad: string, specific: string}|undefined}
 */
export function keywordLabel(entry) {
  const text = (entry.query || pageText(entry)).replace(/[-_/.+,:]+/g, " ");
  let best;
  let bestHits = 0;
  for (const { label, pattern } of MATCHERS) {
    const hits = text.match(pattern)?.length ?? 0;
    if (hits > bestHits) {
      best = label;
      bestHits = hits;
    }
  }
  return best;
}
