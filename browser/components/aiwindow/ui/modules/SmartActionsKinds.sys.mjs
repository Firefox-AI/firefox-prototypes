/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The kinds of page the smart actions toolbar offers Smart Window features
 * for, and what it knows about a page from its URL or the metadata it
 * declares, read on the device: its kind, and the details its actions need,
 * like a price.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * @import { StructuredMetadata } from "moz-src:///toolkit/components/pageextractor/PageExtractor.d.ts"
 */

const lazy = XPCOMUtils.declareLazy({
  AgentPageDetector:
    "moz-src:///browser/components/aiwindow/ui/modules/AgentPageDetector.sys.mjs",
  schemaOrgName:
    "moz-src:///toolkit/components/pageextractor/StructuredMetadataReader.sys.mjs",
  StructuredMetadataReader:
    "moz-src:///toolkit/components/pageextractor/StructuredMetadataReader.sys.mjs",
});

// Schema.org subtypes aren't inferred, so this lists the common ones.
const EVENT_TYPES = [
  "BusinessEvent",
  "ComedyEvent",
  "DanceEvent",
  "EducationEvent",
  "Event",
  "ExhibitionEvent",
  "Festival",
  "FoodEvent",
  "LiteraryEvent",
  "MusicEvent",
  "ScreeningEvent",
  "SocialEvent",
  "SportsEvent",
  "TheaterEvent",
];
const STAY_TYPES = [
  "BedAndBreakfast",
  "Hostel",
  "Hotel",
  "LodgingBusiness",
  "Motel",
  "Resort",
  "VacationRental",
];
const SOLD_OUT = new Set([
  "BackOrder",
  "Discontinued",
  "OutOfStock",
  "SoldOut",
]);

/**
 * What the toolbar knows about a page from its URL or its metadata. Details
 * are parsed on the device and never shown as the page wrote them, so labels
 * built from them can only say what the toolbar's own strings say, except a
 * product's brand and one short word of its name.
 *
 * @typedef {object} PageInfo
 * @property {?string} kind - A key of KINDS.
 * @property {string} [price] - Price of a product or trip, formatted in the
 *   app locale.
 * @property {boolean} [soldOut] - Whether every offer of a product or trip
 *   is sold out.
 * @property {string} [brand] - Brand of a product, or else its site's name.
 * @property {string} [line] - First word of a product's name after any brand
 *   it starts with, like Ultimate for the Gazelle Ultimate C380, to tell apart
 *   two products without different brands to name.
 * @property {boolean} [upcoming] - Whether an event is still to come.
 * @property {string} [steps] - #id of the first step of a recipe or how-to on
 *   the page, or a recipe's first ingredient as text to find on the page.
 */

/**
 * @param {StructuredMetadataReader} reader
 * @param {object} product - The product the page is about, or nothing when
 *   only its Open Graph tags say it's a product.
 * @returns {{brand: ?string, line: ?string}} Its brand, or else the site's
 *   name, and the first word of its name after that brand.
 */
function productNames(reader, product) {
  const brand = (
    reader.text(reader.objects(product.brand)[0]?.name) ??
    reader.text(product.brand) ??
    reader.metaValues("product:brand")[0] ??
    reader.metaValues("og:site_name")[0]
  )
    ?.replace(/[®™©]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const name = reader.text(product.name) ?? reader.metaValues("og:title")[0];
  const [first, second] = (name ?? "").split(/\s+/);
  const line = first?.toLowerCase() == brand?.toLowerCase() ? second : first;
  return {
    // Short, so a label can't hold a sentence.
    brand: brand?.length <= 30 ? brand : null,
    line: /^[\p{L}\p{N}][\p{L}\p{N}.-]{2,19}$/u.test(line) ? line : null,
  };
}

/**
 * @param {?string} text - A price as the page wrote it, like "1.299,00 €".
 * @returns {number} Its amount, or NaN unless it reads only one way: digits
 *   grouped by thousands with one kind of separator, then at most two
 *   decimals after the other kind, so not a range like "10-20".
 */
function parseAmount(text) {
  const match = (text ?? "")
    .replace(/[^\d.,\s-]/g, "")
    .trim()
    .match(/^(\d{1,3}(?:([.,\s])\d{3})*|\d+)(?:([.,])(\d{1,2}))?$/);
  if (!match || (match[2] && match[2] == match[3])) {
    return NaN;
  }
  return Number(`${match[1].replace(/\D/g, "")}.${match[4] ?? 0}`);
}

/**
 * @param {StructuredMetadataReader} reader
 * @param {object} item - What the page offers, like a product or a trip.
 * @returns {{price?: string, soldOut: boolean}} The first offer's price,
 *   formatted, or the page's price meta tags', and whether every offer is
 *   sold out. A product's variants' offers count as its own.
 */
function offerDetails(reader, item) {
  const offers = [item, ...reader.objects(item.hasVariant)].flatMap(entry =>
    reader.objects(entry.offers)
  );
  const availability = offers
    .map(offer => reader.text(offer.availability))
    .filter(Boolean);
  const soldOut =
    !!availability.length &&
    availability.every(name => SOLD_OUT.has(lazy.schemaOrgName(name)));
  const offer = offers.find(entry =>
    reader.text(entry.price ?? entry.lowPrice)
  );
  const amount = parseAmount(
    reader.text(offer?.price ?? offer?.lowPrice) ??
      reader.metaValues("product:price:amount")[0] ??
      reader.metaValues("og:price:amount")[0]
  );
  const currency = (
    reader.text(offer?.priceCurrency) ??
    reader.metaValues("product:price:currency")[0] ??
    reader.metaValues("og:price:currency")[0] ??
    ""
  ).toUpperCase();
  if (!(amount > 0) || !/^[A-Z]{3}$/.test(currency)) {
    return { soldOut };
  }
  return {
    soldOut,
    price: new Intl.NumberFormat(Services.locale.appLocale, {
      style: "currency",
      currency,
      trailingZeroDisplay: "stripIfInteger",
    }).format(amount),
  };
}

/**
 * @param {StructuredMetadataReader} reader
 * @param {*} steps - A recipe's or how-to's steps, which can be in sections.
 * @param {string} page - The page's URL without its fragment.
 * @returns {?string} #id of the first step on the page.
 */
function stepsAnchor(reader, steps, page) {
  return reader
    .objects(steps)
    .flatMap(step => [step, ...reader.objects(step.itemListElement)])
    .map(step => URL.parse(reader.resolveUrl(step.url) ?? ""))
    .find(url => url?.hash.length > 1 && url.href.split("#")[0] == page)?.hash;
}

/**
 * @typedef {object} Kind
 * @property {string[]} types - Types of the one item a page of the kind is
 *   about.
 * @property {(
 *   reader: StructuredMetadataReader,
 *   item: object,
 *   page: string
 * ) => object} [details] - What its actions need from that item.
 * @property {(info: PageInfo) => ?Array<string | object>} [watch] - Fluent ids
 *   of the watch label and of the condition the create form suggests, and
 *   their arguments, or nothing when the page doesn't change in a way worth
 *   watching.
 * @property {boolean} [compare] - Whether a Smart Page compares the open
 *   pages of the kind.
 * @property {string} [smartPage] - Fluent id of the Smart Page one page of
 *   the kind makes.
 * @property {string} [jump] - Fluent id of jumping to its steps.
 * @property {string[]} [ogTypes] - Open Graph types that make a page this
 *   kind when it declares no item of it, like product or profile.
 */

/**
 * The kinds of page, most specific first, since a page is the first kind it
 * declares exactly one item of. Trips, stays and events come before
 * products, since a page selling one often declares a product too.
 *
 * @type {Record<string, Kind>}
 */
export const KINDS = {
  recipe: {
    types: ["Recipe"],
    // Jumping to the first ingredient finds the recipe when its steps have no
    // anchor, and does nothing when the page doesn't show the text.
    details: (reader, recipe, page) => ({
      steps:
        stepsAnchor(reader, recipe.recipeInstructions, page) ??
        reader.text(recipe.recipeIngredient),
    }),
    compare: true,
    smartPage: "smart-actions-smart-page-recipe",
    jump: "smart-actions-jump-recipe",
  },
  "how-to": {
    types: ["HowTo"],
    details: (reader, howTo, page) => ({
      steps: stepsAnchor(reader, howTo.step, page),
    }),
    jump: "smart-actions-jump-steps",
  },
  trip: {
    types: ["TouristTrip", "Trip"],
    details: offerDetails,
    watch: ({ price }) =>
      price && [
        "smart-actions-watch-trip-price",
        "smart-actions-watch-trip-price-condition",
        { price },
      ],
    compare: true,
    smartPage: "smart-actions-smart-page-trip",
  },
  stay: {
    types: STAY_TYPES,
    // Places to stay declare no price, since it depends on the dates.
    watch: () => [
      "smart-actions-watch-stay",
      "smart-actions-watch-stay-condition",
    ],
    compare: true,
  },
  event: {
    types: EVENT_TYPES,
    details: (reader, event) => ({
      upcoming: Date.parse(reader.text(event.startDate)) > Date.now(),
    }),
    watch: ({ upcoming }) =>
      upcoming && [
        "smart-actions-watch-event",
        "smart-actions-watch-event-condition",
      ],
  },
  product: {
    types: ["Product", "ProductGroup"],
    ogTypes: ["product"],
    details: (reader, product) => ({
      ...offerDetails(reader, product),
      ...productNames(reader, product),
    }),
    watch: ({ price, soldOut }) => {
      if (soldOut) {
        return [
          "smart-actions-watch-restock",
          "smart-actions-watch-restock-condition",
        ];
      }
      return price
        ? [
            "smart-actions-watch-price",
            "smart-actions-watch-price-condition",
            { price },
          ]
        : [
            "smart-actions-watch-product",
            "smart-actions-watch-product-condition",
          ];
    },
    compare: true,
  },
  live: {
    types: ["LiveBlogPosting"],
    watch: () => [
      "smart-actions-watch-live",
      "smart-actions-watch-live-condition",
    ],
  },
  // Someone's page, like a GitHub or social profile, which changes when they
  // post or publish something.
  profile: {
    types: ["ProfilePage"],
    ogTypes: ["profile"],
    watch: () => [
      "smart-actions-watch-profile",
      "smart-actions-watch-profile-condition",
    ],
  },
};

/**
 * @param {StructuredMetadata} metadata - From the page, so untrusted.
 * @param {string} page - The page's URL without its fragment, from the parent
 *   rather than from what the page says.
 * @returns {PageInfo} What the page declares it is about: the one item of a
 *   kind that isn't part of another item, so not a product's variants, a
 *   trip's days or a paywall's subscription. A page listing several items of
 *   a kind is about none of them.
 */
function declaredInfo(metadata, page) {
  const reader = new lazy.StructuredMetadataReader(metadata);
  for (const [kind, { types, details }] of Object.entries(KINDS)) {
    const items = reader
      .findItems(...types)
      .filter(item => reader.depthOf(item) == 0);
    if (items.length == 1) {
      return { kind, ...details?.(reader, items[0], page) };
    }
  }
  // Without its subtype, so product.item is a product.
  const ogType = reader.metaValues("og:type")[0]?.split(".")[0];
  const kind = Object.keys(KINDS).find(name =>
    KINDS[name].ogTypes?.includes(ogType)
  );
  return kind
    ? { kind, ...KINDS[kind].details?.(reader, {}, page) }
    : { kind: null };
}

/**
 * What each browser's page declares, for the document and URL it was read
 * from, since a page like a bot check can be replaced at the same URL. Reading
 * happens on the device: the metadata doesn't leave it.
 *
 * @type {WeakMap<MozBrowser, {key: string, info: PageInfo}>}
 */
const declaredInfos = new WeakMap();

/**
 * @param {MozBrowser} browser
 * @returns {string} Which document and URL the browser shows.
 */
function declaredKey(browser) {
  return `${browser.innerWindowID} ${browser.currentURI.specIgnoringRef}`;
}

/**
 * @param {MozBrowser} browser
 * @param {(browser: MozBrowser) => void} onDeclared - See pageInfo.
 */
async function readDeclaredInfo(browser, onDeclared) {
  const key = declaredKey(browser);
  const page = browser.currentURI.specIgnoringRef;
  declaredInfos.set(browser, { key, info: { kind: null } });
  let info;
  try {
    info = declaredInfo(
      await browser.browsingContext.currentWindowGlobal
        .getActor("PageExtractor")
        .getStructuredMetadata(),
      page
    );
  } catch {
    // The page navigated or closed while it was read.
    return;
  }
  if (declaredInfos.get(browser).key == key && info.kind) {
    declaredInfos.set(browser, { key, info });
    onDeclared(browser);
  }
}

/**
 * @param {MozBrowser} browser
 * @param {(browser: MozBrowser) => void} onDeclared - Called once reading the
 *   page finds what it declares, which can change what this returns.
 * @returns {PageInfo} What the browser's page is: a page the browser knows
 *   from its URL is that, otherwise it is what the page declares once read.
 */
export function pageInfo(browser, onDeclared) {
  const uri = browser.currentURI;
  if (
    (!uri.schemeIs("http") && !uri.schemeIs("https")) ||
    !browser.browsingContext?.currentWindowGlobal
  ) {
    return { kind: null };
  }
  if (declaredInfos.get(browser)?.key != declaredKey(browser)) {
    readDeclaredInfo(browser, onDeclared);
  }
  const { info } = declaredInfos.get(browser);
  return lazy.AgentPageDetector.isProductURL(uri) && info.kind != "product"
    ? { kind: "product" }
    : info;
}
