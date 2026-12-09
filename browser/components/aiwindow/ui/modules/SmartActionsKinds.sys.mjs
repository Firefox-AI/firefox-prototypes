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
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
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
const RESTAURANT_TYPES = [
  "Bakery",
  "BarOrPub",
  "CafeOrCoffeeShop",
  "FastFoodRestaurant",
  "FoodEstablishment",
  "IceCreamShop",
  "Restaurant",
];
const SOFTWARE_TYPES = [
  "MobileApplication",
  "SoftwareApplication",
  "VideoGame",
  "WebApplication",
];
const ARTICLE_TYPES = ["Article", "BlogPosting", "NewsArticle", "Report"];
// How fast an article is read, for its reading time.
const WORDS_PER_MINUTE = 230;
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
 * @param {?string} text - A name the page gives, like a venue's.
 * @param {number} [max] - How long it can be.
 * @returns {?string} The name, when it's short and not a sentence, so a label
 *   can't hold the page's instructions.
 */
function shortName(text, max = 30) {
  const name = text?.replace(/\s+/g, " ").trim();
  return name && name.length <= max && !/[.!?:;"<>]/.test(name) ? name : null;
}

/**
 * @param {?string} duration - An ISO 8601 duration, like PT1H30M.
 * @returns {?number} Its whole minutes, or null when it has none.
 */
function minutes(duration) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(
    duration ?? ""
  );
  const total = match
    ? (+match[1] || 0) * 1440 + (+match[2] || 0) * 60 + (+match[3] || 0)
    : 0;
  return total > 0 ? total : null;
}

/**
 * @param {number} time - Minutes.
 * @returns {{minutes: number, hours: number}} The minutes, and the same in
 *   whole hours for a label, or 0 when it's under an hour and a half.
 */
function inHours(time) {
  return { minutes: time, hours: time >= 90 ? Math.round(time / 60) : 0 };
}

/**
 * @param {*} value - A property holding one entry or a list of them.
 * @returns {?number} How many entries it has, or null for none.
 */
function count(value) {
  return [value].flat().filter(Boolean).length || null;
}

/**
 * @param {StructuredMetadataReader} reader
 * @param {*} value - A date the page gives.
 * @returns {?Date} It, when it's still to come.
 */
function futureDate(reader, value) {
  const time = Date.parse(reader.text(value));
  return time > Date.now() ? new Date(time) : null;
}

/**
 * @param {Date} date
 * @returns {string} Its day, like "December 12", in the app locale.
 */
function formatDay(date) {
  return new Intl.DateTimeFormat(Services.locale.appLocale, {
    month: "long",
    day: "numeric",
  }).format(date);
}

/**
 * @param {StructuredMetadataReader} reader
 * @param {object} place - A restaurant or other place with opening hours.
 * @returns {?string} When it closes today, like "10 PM", if it's open now.
 */
function closesAt(reader, place) {
  const now = new Date();
  const today = now.toLocaleDateString("en-US", { weekday: "long" });
  const hhmm = now.toTimeString().slice(0, 5);
  for (const spec of reader.objects(place.openingHoursSpecification)) {
    const days = [spec.dayOfWeek].flat().map(day => lazy.schemaOrgName(day));
    const opens = reader.text(spec.opens)?.slice(0, 5);
    const closes = reader.text(spec.closes)?.slice(0, 5);
    if (days.includes(today) && opens <= hhmm && hhmm < closes) {
      const [hours, mins] = closes.split(":").map(Number);
      return new Intl.DateTimeFormat(Services.locale.appLocale, {
        hour: "numeric",
        minute: mins ? "2-digit" : undefined,
      }).format(new Date(now.getFullYear(), 0, 1, hours, mins));
    }
  }
  return null;
}

/**
 * @param {StructuredMetadataReader} reader
 * @param {object} app - A software application.
 * @returns {?string} This device's platform, as AppConstants names it, when
 *   the application says it runs there.
 */
function supportedPlatform(reader, app) {
  const systems = [app.operatingSystem]
    .flat()
    .map(system => reader.text(system)?.toLowerCase() ?? "")
    .join(" ");
  const { platform } = lazy.AppConstants;
  const names = { macosx: /mac|os x/, win: /windows/, linux: /linux|ubuntu/ };
  return names[platform]?.test(systems) ? platform : null;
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
 * @property {(info: PageInfo) => Array<?Array<string | object>>} [smartPages]
 *   - Fluent ids of the Smart Pages one page of the kind can make, best first,
 *   each with the arguments its label and focus take. The focus message has
 *   the label's id with "-focus" added, and tells the Smart Page what to make.
 *   For something kept and used, like a list, plan or guide.
 * @property {(info: PageInfo) => Array<?Array<string | object>>} [chats] -
 *   Fluent ids of questions about one page of the kind, each with its
 *   arguments. The message the chat asks has the id with "-message" added.
 *   For an answer read once, where a Smart Page would be too much.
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
      ingredients: count(recipe.recipeIngredient),
      minutes: minutes(reader.text(recipe.totalTime)),
      servings: parseInt(reader.text(recipe.recipeYield)) || null,
    }),
    compare: true,
    smartPages: ({ ingredients, minutes: time, servings }) => [
      ingredients && [
        "smart-actions-smart-page-shopping-list",
        { count: ingredients },
      ],
      time && ["smart-actions-smart-page-cook-along", inHours(time)],
      servings && ["smart-actions-smart-page-scale", { servings }],
      ["smart-actions-smart-page-recipe"],
    ],
    jump: "smart-actions-jump-recipe",
  },
  "how-to": {
    types: ["HowTo"],
    details: (reader, howTo, page) => ({
      steps: stepsAnchor(reader, howTo.step, page),
      tools: count(howTo.tool),
      supplies: count(howTo.supply),
      stepCount:
        reader
          .objects(howTo.step)
          .flatMap(step =>
            reader.objects(step.itemListElement).length
              ? reader.objects(step.itemListElement)
              : [step]
          ).length || null,
      minutes: minutes(reader.text(howTo.totalTime)),
    }),
    smartPages: ({ tools, supplies, stepCount, minutes: time }) => [
      (tools || supplies) && [
        "smart-actions-smart-page-checklist",
        { tools: tools ?? 0, supplies: supplies ?? 0 },
      ],
      stepCount && [
        "smart-actions-smart-page-step-by-step",
        { count: stepCount },
      ],
      time && ["smart-actions-smart-page-project-plan", inHours(time)],
    ],
    jump: "smart-actions-jump-steps",
  },
  trip: {
    types: ["TouristTrip", "Trip"],
    details: (reader, trip) => ({
      ...offerDetails(reader, trip),
      stops:
        reader
          .objects(trip.itinerary)
          .flatMap(list =>
            reader.objects(list.itemListElement).length
              ? reader.objects(list.itemListElement)
              : [list]
          ).length || null,
    }),
    watch: ({ price }) =>
      price && [
        "smart-actions-watch-trip-price",
        "smart-actions-watch-trip-price-condition",
        { price },
      ],
    compare: true,
    smartPages: ({ stops }) => [
      ["smart-actions-smart-page-trip"],
      stops && ["smart-actions-smart-page-day-by-day", { count: stops }],
      ["smart-actions-smart-page-packing-list"],
    ],
  },
  stay: {
    types: STAY_TYPES,
    details: (reader, stay) => ({
      place: shortName(
        reader.text(reader.objects(stay.address)[0]?.addressLocality)
      ),
    }),
    smartPages: ({ place }) => [
      place && ["smart-actions-smart-page-around", { place }],
    ],
    chats: () => [["smart-actions-chat-before-booking"]],
    // Places to stay declare no price, since it depends on the dates.
    watch: () => [
      "smart-actions-watch-stay",
      "smart-actions-watch-stay-condition",
    ],
    compare: true,
  },
  event: {
    types: EVENT_TYPES,
    details: (reader, event) => {
      const start = futureDate(reader, event.startDate);
      return {
        upcoming: !!start,
        days: start && Math.ceil((start - Date.now()) / 86400000),
        evening: start?.getHours() >= 17,
        venue: shortName(reader.text(reader.objects(event.location)[0]?.name)),
      };
    },
    smartPages: ({ upcoming, days, venue, evening }) =>
      upcoming
        ? [
            venue && [
              evening
                ? "smart-actions-smart-page-night-out"
                : "smart-actions-smart-page-day-out",
              { venue },
            ],
            ["smart-actions-smart-page-countdown", { days }],
          ]
        : [],
    chats: ({ upcoming, venue }) => [
      upcoming && venue && ["smart-actions-chat-getting-there", { venue }],
    ],
    watch: ({ upcoming }) =>
      upcoming && [
        "smart-actions-watch-event",
        "smart-actions-watch-event-condition",
      ],
  },
  job: {
    types: ["JobPosting"],
    details: (reader, job) => {
      const closes = futureDate(reader, job.validThrough);
      return {
        org: shortName(
          reader.text(reader.objects(job.hiringOrganization)[0]?.name)
        ),
        closes: closes && formatDay(closes),
      };
    },
    compare: true,
    smartPages: ({ org, closes }) => [
      org && ["smart-actions-smart-page-interview", { org }],
      ["smart-actions-smart-page-resume"],
      closes && ["smart-actions-smart-page-apply-by", { date: closes }],
    ],
  },
  software: {
    types: SOFTWARE_TYPES,
    details: (reader, app) => {
      const version = reader.text(app.softwareVersion);
      return {
        os: supportedPlatform(reader, app),
        version: /^[\w.-]{1,15}$/.test(version ?? "") ? version : null,
      };
    },
    smartPages: ({ os, version }) => [
      os && ["smart-actions-smart-page-setup", { os }],
      version && ["smart-actions-smart-page-whats-new", { version }],
      ["smart-actions-smart-page-quick-start"],
    ],
  },
  restaurant: {
    types: RESTAURANT_TYPES,
    details: (reader, place) => ({ closes: closesAt(reader, place) }),
    compare: true,
    smartPages: ({ closes }) => [
      closes
        ? ["smart-actions-smart-page-visit-open", { time: closes }]
        : ["smart-actions-smart-page-visit"],
      ["smart-actions-smart-page-group-dinner"],
    ],
    chats: () => [["smart-actions-chat-what-to-order"]],
  },
  product: {
    types: ["Product", "ProductGroup"],
    ogTypes: ["product"],
    details: (reader, product) => ({
      ...offerDetails(reader, product),
      ...productNames(reader, product),
      reviews:
        parseInt(
          reader.text(
            reader.objects(product.aggregateRating)[0]?.reviewCount ??
              reader.objects(product.aggregateRating)[0]?.ratingCount
          )
        ) || null,
    }),
    smartPages: ({ brand }) => [
      brand
        ? ["smart-actions-smart-page-spec-sheet-brand", { brand }]
        : ["smart-actions-smart-page-spec-sheet"],
    ],
    chats: ({ reviews }) => [
      reviews && ["smart-actions-chat-reviews", { count: reviews }],
      ["smart-actions-chat-before-buying"],
    ],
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
  faq: {
    types: ["FAQPage"],
    details: (reader, faq) => ({ questions: count(faq.mainEntity) }),
    smartPages: ({ questions }) => [
      questions && ["smart-actions-smart-page-faq", { count: questions }],
      ["smart-actions-smart-page-faq-cheat-sheet"],
    ],
  },
  // Last, since many pages call themselves articles.
  article: {
    types: ARTICLE_TYPES,
    details: (reader, article) => {
      const words = parseInt(reader.text(article.wordCount));
      return {
        minutes:
          words > WORDS_PER_MINUTE * 2
            ? Math.round(words / WORDS_PER_MINUTE)
            : null,
      };
    },
    smartPages: ({ minutes: time }) => [
      time && ["smart-actions-smart-page-key-points", { minutes: time }],
    ],
    chats: () => [["smart-actions-chat-background"]],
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
