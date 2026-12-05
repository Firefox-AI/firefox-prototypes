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
      : JSON.stringify({ "@context": "https://schema.org", ...ITEMS[kind] })
  }</script>
</head>
<body>
  <div style="height: 5000px"></div>
  <h2 id="steps">Steps</h2>
  <p>2 cups dried pinto beans</p>
</body>
</html>`);
}
