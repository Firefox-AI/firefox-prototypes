/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A page declaring the item its ?kind names, with a part far down to jump to.
// The other kinds declare something the toolbar has no actions for.
const ITEMS = {
  recipe: {
    "@type": "Recipe",
    name: "Chili",
    recipeIngredient: ["2 cups dried pinto beans"],
    recipeInstructions: [
      { "@type": "HowToStep", text: "Simmer the beans.", url: "#steps" },
    ],
  },
  "recipe-without-anchors": {
    "@type": "Recipe",
    name: "Stew",
    recipeIngredient: ["2 cups dried pinto beans"],
    recipeInstructions: [{ "@type": "HowToStep", text: "Simmer the beans." }],
  },
  "how-to": {
    "@type": "HowTo",
    name: "Soak beans",
    step: [
      {
        "@type": "HowToSection",
        itemListElement: [
          { "@type": "HowToStep", text: "Cover the beans.", url: "#steps" },
        ],
      },
    ],
  },
  product: {
    "@type": "Product",
    name: "Soup pot",
    offers: {
      "@type": "Offer",
      price: "129.00",
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
    },
  },
  // Products that declare their brands.
  "brand-example": {
    "@type": "Product",
    name: "Soup pot",
    brand: { "@type": "Brand", name: "Example" },
  },
  "brand-test1": { "@type": "Product", name: "Stockpot", brand: "Test1" },
  // Like a store's page, which declares nothing to name it by.
  "unnamed-product": { "@type": "Product" },
  "brand-example-stockpot": {
    "@type": "Product",
    name: "Example Stockpot 8 qt",
    brand: "Example",
  },
  "sold-out": {
    "@type": "ProductGroup",
    name: "Soup pot",
    hasVariant: [
      {
        "@type": "Product",
        offers: { "@type": "Offer", availability: "OutOfStock" },
      },
    ],
  },
  trip: {
    "@type": "TouristTrip",
    name: "Coast walk",
    offers: { "@type": "Offer", price: 1234, priceCurrency: "USD" },
  },
  // Like a tour seller's page, which also declares the trip as a product.
  package: {
    "@graph": [
      {
        "@type": "Trip",
        name: "Coast walk",
        offers: { "@type": "Offer", price: 1234, priceCurrency: "USD" },
      },
      {
        "@type": "Product",
        name: "Coast walk",
        offers: {
          "@type": "AggregateOffer",
          lowPrice: 1234,
          priceCurrency: "USD",
        },
      },
    ],
  },
  // Like a rental listing, which declares a product without a price.
  stay: {
    "@graph": [
      { "@type": "VacationRental", name: "Cottage" },
      { "@type": "Product", name: "Cottage" },
    ],
  },
  "decimal-comma": {
    "@type": "Product",
    name: "Soup pot",
    offers: { "@type": "Offer", price: "1.299,00", priceCurrency: "EUR" },
  },
  "price-range": {
    "@type": "Product",
    name: "Soup pot",
    offers: { "@type": "Offer", price: "10-20", priceCurrency: "USD" },
  },
  // Like a ticket seller's page, which also declares the event as a product.
  ticket: {
    "@graph": [
      { "@type": "MusicEvent", name: "Concert", startDate: "2099-01-01T20:00" },
      {
        "@type": "Product",
        name: "Concert ticket",
        offers: { "@type": "Offer", price: 80, priceCurrency: "USD" },
      },
    ],
  },
  event: {
    "@type": "MusicEvent",
    name: "Concert",
    startDate: "2099-01-01T20:00",
  },
  live: {
    "@type": "LiveBlogPosting",
    headline: "Election night",
  },
  "no-currency": {
    "@type": "Product",
    name: "Soup pot",
    offers: { "@type": "Offer", price: "129.00" },
  },
  // Like a Mastodon or YouTube profile.
  "profile-page": {
    "@type": "ProfilePage",
    mainEntity: { "@type": "Person", name: "Someone" },
  },
  "two-recipes": {
    "@graph": [
      { "@type": "Recipe", name: "Chili" },
      { "@type": "Recipe", name: "Stew" },
    ],
  },
};

// Pages that only say what they are in their Open Graph tags.
const META = {
  "og-product": {
    "og:type": "product",
    "og:site_name": "Example&reg;",
    "og:title": "Adult Bike",
    "og:price:amount": "399.00",
    "og:price:currency": "USD",
  },
  "og-product-item": {
    "og:type": "product.item",
    "og:price:amount": "25",
    "og:price:currency": "USD",
  },
  // Like a GitHub or Instagram profile, which declares only Open Graph tags.
  "og-profile": { "og:type": "profile", "og:title": "Someone" },
};

/**
 * Pages declaring everything the Smart Page actions of their kind use, with
 * dates and opening hours relative to now.
 *
 * @returns {object} Items by kind.
 */
function showcase() {
  const inDays = days => new Date(Date.now() + days * 86400000).toISOString();
  const closes = `${String(Math.min(new Date().getHours() + 3, 23)).padStart(2, "0")}:00`;
  return {
    "showcase-recipe": {
      "@type": "Recipe",
      name: "Weeknight chili",
      recipeYield: "6 servings",
      totalTime: "PT45M",
      recipeIngredient: [
        "2 cups dried pinto beans",
        "1 onion",
        "2 cloves garlic",
        "1 tbsp smoked paprika",
        "1 can tomatoes",
        "1 tsp cumin",
        "1 bell pepper",
        "Salt",
        "Cheddar",
        "Sour cream",
        "Cilantro",
        "Lime",
      ],
    },
    "showcase-how-to": {
      "@type": "HowTo",
      name: "Build a raised garden bed",
      totalTime: "PT3H",
      tool: ["Drill", "Saw", "Tape measure", "Level"],
      supply: ["Cedar boards", "Screws", "Soil"],
      step: [
        { "@type": "HowToStep", text: "Cut the boards." },
        { "@type": "HowToStep", text: "Screw the frame." },
        { "@type": "HowToStep", text: "Level the site." },
        { "@type": "HowToStep", text: "Set the frame." },
        { "@type": "HowToStep", text: "Fill with soil." },
      ],
    },
    "showcase-trip": {
      "@type": "TouristTrip",
      name: "Portugal coast",
      itinerary: {
        "@type": "ItemList",
        itemListElement: ["Lisbon", "Sintra", "Cascais", "Évora", "Lagos"].map(
          name => ({ "@type": "Place", name })
        ),
      },
      offers: { "@type": "Offer", price: "1234", priceCurrency: "USD" },
    },
    "showcase-stay": {
      "@type": "VacationRental",
      name: "Sunny loft",
      address: { "@type": "PostalAddress", addressLocality: "Lisbon" },
    },
    "showcase-event": {
      "@type": "MusicEvent",
      name: "Summer concert",
      startDate: inDays(3),
      location: { "@type": "Place", name: "Red Rocks" },
    },
    "showcase-job": {
      "@type": "JobPosting",
      title: "Senior Frontend Engineer",
      hiringOrganization: { "@type": "Organization", name: "Mozilla" },
      validThrough: inDays(10),
    },
    "showcase-software": {
      "@type": "SoftwareApplication",
      name: "Photo editor",
      softwareVersion: "2.4.1",
      operatingSystem: "macOS, Windows, Linux",
    },
    "showcase-restaurant": {
      "@type": "Restaurant",
      name: "Taqueria",
      servesCuisine: "Mexican",
      openingHoursSpecification: {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
          "Sunday",
        ],
        opens: "00:00",
        closes,
      },
    },
    "showcase-product": {
      "@type": "Product",
      name: "Ultimate C380",
      brand: { "@type": "Brand", name: "Gazelle" },
      aggregateRating: { "@type": "AggregateRating", reviewCount: 1204 },
      offers: { "@type": "Offer", price: "3999", priceCurrency: "USD" },
    },
    "showcase-faq": {
      "@type": "FAQPage",
      mainEntity: Array.from({ length: 14 }, (_, index) => ({
        "@type": "Question",
        name: `Question ${index + 1}`,
      })),
    },
    "showcase-article": {
      "@type": "NewsArticle",
      headline: "The city's new transit plan",
      wordCount: 1840,
    },
  };
}

// A block that isn't JSON, which the page's metadata leaves out.
const BROKEN = `{ "@type": "Recipe", "name": `;

function handleRequest(request, response) {
  const kind = new URLSearchParams(request.queryString).get("kind");
  response.setHeader("Content-Type", "text/html; charset=utf-8", false);
  response.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${kind}</title>
  ${Object.entries(META[kind] ?? {})
    .map(
      ([property, content]) =>
        `<meta property="${property}" content="${content}">`
    )
    .join("\n  ")}
  <script type="application/ld+json">${
    kind == "broken"
      ? BROKEN
      : JSON.stringify({
          "@context": "https://schema.org",
          ...(ITEMS[kind] ?? showcase()[kind]),
        })
  }</script>
</head>
<body>
  <div style="height: 5000px"></div>
  <h2 id="steps">Steps</h2>
  <p>2 cups dried pinto beans</p>
</body>
</html>`);
}
