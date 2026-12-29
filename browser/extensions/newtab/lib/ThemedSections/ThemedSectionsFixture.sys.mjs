/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const PARIS = { broad: "travel", specific: "paris" };
const PASTA = { broad: "cooking", specific: "pasta" };
const SNEAKERS = { broad: "shopping", specific: "sneakers" };
const FOOTBALL = { broad: "sports", specific: "football" };
const OTHER = { broad: "other", specific: "" };
const STORY_LABELS = { paris: PARIS, pasta: PASTA };

// Real articles, in the shape of the prototype's real-stories.json. Each image
// is the article's own og:image address and loads from the publisher.
const STORIES = [
  {
    label: "paris",
    title:
      "4 Days in Paris: Take 3-Hour Lunches, Stroll in a Movie Setting, and Skip the Louvre",
    publisher: "AFAR",
    url: "https://www.afar.com/magazine/how-to-have-the-perfect-long-weekend-in-paris",
    image:
      "https://afar.brightspotcdn.com/dims4/default/65945bc/2147483647/strip/true/crop/3000x1500+0+484/resize/1440x720!/quality/90/?url=https%3A%2F%2Fk3-prod-afar-media.s3.us-west-2.amazonaws.com%2Fbrightspot%2Fd6%2Fc4%2F0d765a10467db7a09419f5e36039%2Ffrance-paris-place-des-vosges-shutterstock-2612024797.jpg",
  },
  {
    label: "paris",
    title: "13 Best Things to Do in Paris (With Planning Tips)",
    publisher: "Lonely Planet",
    url: "https://www.lonelyplanet.com/articles/best-things-to-do-in-paris",
    image:
      "https://d2vbr83hnyiux1.cloudfront.net/image/975050285728/image_o66085206d139ef6o928qemp10/-FWEBP-Ro:5,w:1200,h:630,n:default",
  },
  {
    label: "paris",
    title: "15 things to do on your first trip to Paris",
    publisher: "The Points Guy",
    url: "https://thepointsguy.com/travel/paris-must-dos-first-time-trip",
    image:
      "https://media.thepointsguy.com/images/msjy4xtu/production/b1eed6addf8c0461501c7cb99248d096d697b6f4-1280x720.jpg?w=2048&fm=webp&q=75&fit=max",
  },
  {
    label: "paris",
    title: "Time to Rise: Learning the Secret of Paris Boulangeries",
    publisher: "AFAR",
    url: "https://www.afar.com/magazine/time-to-rise",
    image:
      "https://afar.brightspotcdn.com/dims4/default/5fca1e8/2147483647/strip/true/crop/583x292+0+73/resize/1440x720!/quality/90/?url=https%3A%2F%2Fk3-prod-afar-media.s3.us-west-2.amazonaws.com%2Fbrightspot%2Ffc%2F32%2Ffc13607e53387dc87ab3310a833e%2Foriginal-bread.jpeg",
  },
  {
    label: "paris",
    title: "Your guide to visiting the Eiffel Tower",
    publisher: "CNN",
    url: "https://www.cnn.com/travel/article/eiffel-tower-guide/index.html",
    image:
      "https://media.cnn.com/api/v1/images/stellar/prod/170801114832-eiffel-tower-guide-base.jpg?q=x_4,y_215,h_1228,w_2182,c_crop/w_800",
  },
  {
    label: "paris",
    title: "A guide to all 20 arrondissements in Paris",
    publisher: "Lonely Planet",
    url: "https://www.lonelyplanet.com/articles/guide-paris-arrondissements",
    image:
      "https://d2vbr83hnyiux1.cloudfront.net/image/975050285728/image_3tefgk62hd7qr74t5fn2t2t141/-FWEBP-Ro:5,w:1200,h:630,n:default",
  },
  {
    label: "paris",
    title: "What to do in Paris, according to Antoni Porowski",
    publisher: "National Geographic",
    url: "https://www.nationalgeographic.com/travel/article/paris-france-best-of-the-world-antoni-porowski",
    image:
      "https://i.natgeofe.com/n/cc5f1a6e-9cfa-4bf0-aabd-f220dbecf9db/102_Paris_BestOfTheWorldWithAntoniPorowski_14EDIT_16x9.jpg?w=1200",
  },
  {
    label: "paris",
    title:
      "Waiters Race Through the Streets of Paris While Balancing Trays of Coffee and Croissants",
    publisher: "Smithsonian Magazine",
    url: "https://www.smithsonianmag.com/smart-news/waiters-and-waitresses-raced-through-the-streets-of-paris-180984025/",
    image:
      "https://th-thumbnailer.cdn-si-edu.com/FQaGwkYbIZmDw08x9k6g6LchUmQ=/fit-in/1600x0/filters:focal(2813x1875:2814x1876)/https://tf-cmsv2-smithsonianmag-media.s3.amazonaws.com/filer_public/ab/d4/abd41627-34e8-48bd-8431-f3dcf933fcbe/gettyimages-2102837037.jpg",
  },
  {
    label: "paris",
    title: "How to Spend One Perfect Day in Paris",
    publisher: "AFAR",
    url: "https://www.afar.com/magazine/how-to-spend-a-perfect-day-in-paris",
    image:
      "https://afar.brightspotcdn.com/dims4/default/1b638c6/2147483647/strip/true/crop/3000x1500+0+220/resize/1440x720!/quality/90/?url=https%3A%2F%2Fk3-prod-afar-media.s3.us-west-2.amazonaws.com%2Fbrightspot%2Fed%2Fd3%2F139388564fedbd31e1a679c01b7b%2Ffrance-paris-tuileries-gardens-shutterstock-2610631073.jpg",
  },
  {
    label: "paris",
    title: "The best day trips from Paris right now",
    publisher: "Time Out",
    url: "https://www.timeout.com/paris/en/things-to-do/best-day-trips-from-paris",
    image: "https://media.timeout.com/images/105982240/image.jpg",
  },
  {
    label: "paris",
    title: "When is the best time to go to Paris?",
    publisher: "Lonely Planet",
    url: "https://www.lonelyplanet.com/articles/best-time-to-visit-paris",
    image:
      "https://d2vbr83hnyiux1.cloudfront.net/image/975050285728/image_dih2tardud6kreufv9vdvkor3q/-FWEBP-Ro:5,w:1200,h:630,n:default",
  },
  {
    label: "paris",
    title: "The joys of slowly savoring Paris",
    publisher: "CNN",
    url: "https://edition.cnn.com/travel/article/leisurely-paris/index.html",
    image:
      "https://media.cnn.com/api/v1/images/stellar/prod/111007055537-leisurely-paris-locks-pont-de-arts.jpg?q=x_0,y_240,h_1440,w_2560,c_crop/w_800",
  },
  {
    label: "pasta",
    title: "The Untold History of Pasta",
    publisher: "Saveur",
    url: "https://www.saveur.com/untold-pasta-history/",
    image:
      "https://www.saveur.com/uploads/2019/03/18/KPEFFYZ64HZPHK3OBBKBI6UDFM.jpeg?auto=webp&width=1393&height=2000",
  },
  {
    label: "pasta",
    title: "The Twisted History of Pasta",
    publisher: "National Geographic",
    url: "https://www.nationalgeographic.com/history/history-magazine/article/daily-life-pasta-italy-neapolitan-diet",
    image:
      "https://i.natgeofe.com/n/71c483d0-e2c4-4209-8888-02129d74242f/naples-macaroni-eaters_16x9.jpg?w=1200",
  },
  {
    label: "pasta",
    title: "The Surprising Origins Behind 15 Pasta Shapes",
    publisher: "Mental Floss",
    url: "https://www.mentalfloss.com/food/stories-behind-pasta-shapes",
    image:
      "https://images2.minutemediacdn.com/image/upload/c_crop,x_0,y_150,w_2121,h_1193/c_fill,w_1440,ar_1440:810,f_auto,q_auto,g_auto/images/voltaxMediaLibrary/mmsport/mentalfloss/01hqv99jdxt7r3s5btaw.jpg",
  },
  {
    label: "pasta",
    title:
      "Your Ten-Step Guide to Cooking the Perfect Pasta, Including How to Salt the Water",
    publisher: "Smithsonian Magazine",
    url: "https://www.smithsonianmag.com/arts-culture/your-ten-step-guide-to-perfect-pasta-946855/",
    image:
      "https://th-thumbnailer.cdn-si-edu.com/ymrxb07-5x06Bo8hLy3pjB8x4fg=/fit-in/1600x0/filters:focal(1061x707:1062x708)/https://tf-cmsv2-smithsonianmag-media.s3.amazonaws.com/filer_public/b5/a6/b5a629dc-f49a-4270-8430-b5856c206a6d/gettyimages-1224603320.jpg",
  },
  {
    label: "pasta",
    title: "foolproof cacio e pepe",
    publisher: "Smitten Kitchen",
    url: "https://smittenkitchen.com/2018/09/foolproof-cacio-e-pepe/",
    image:
      "https://i0.wp.com/smittenkitchen.com/wp-content/uploads//2018/09/foolproof-cacio-e-pepe.jpg?fit=1200%2C800&quality=89&ssl=1",
  },
  {
    label: "pasta",
    title:
      "Lasagne: the history and countless variations of a true Italian classic",
    publisher: "National Geographic",
    url: "https://www.nationalgeographic.com/travel/article/lasagne-history-countless-variations-true-italian-classic",
    image:
      "https://i.natgeofe.com/n/a3141c10-ab51-44a2-9a62-23ee5b2ecf36/natgeo_lasagne_ingredients_228_232_hr_16x9.jpg?w=1200",
  },
  {
    label: "pasta",
    title: "The Ultimate Guide To Making Restaurant-Worthy Pasta At Home",
    publisher: "Tasting Table",
    url: "https://www.tastingtable.com/1715762/ultimate-guide-restaurant-worthy-pasta/",
    image:
      "https://www.tastingtable.com/img/gallery/the-ultimate-guide-to-making-restaurant-worthy-pasta-at-home/l-intro-1796985004.jpg",
  },
  {
    label: "pasta",
    title: "How to make colorful two-toned pasta",
    publisher: "King Arthur Baking",
    url: "https://www.kingarthurbaking.com/blog/2021/07/05/how-to-make-colorful-two-toned-pasta",
    image:
      "https://www.kingarthurbaking.com/sites/default/files/2021-06/multi-colored-pasta-hero_0.jpg",
  },
  {
    label: "pasta",
    title:
      "Meet the Engineers and Outlaw Orecchiette Masters That Make Your Favorite Pastas Possible",
    publisher: "Saveur",
    url: "https://www.saveur.com/lives-of-pasta/",
    image:
      "https://www.saveur.com/uploads/2019/03/18/MTLTRED4KQBFRRCIPSG4BUS47U.jpg?auto=webp",
  },
  {
    label: "pasta",
    title: "Uncover The History of Pasta",
    publisher: "PBS",
    url: "https://www.pbs.org/food/stories/uncover-the-history-of-pasta",
    image:
      "https://dmlxzvnzyohme.cloudfront.net/2012/07/_1200x630_crop_center-center_82_none_ns/Pasta-with-Tomatoes-and-Basil.jpg?mtime=1697261555",
  },
  {
    label: "pasta",
    title: "Simple Spaghetti Carbonara Recipe",
    publisher: "Tasting Table",
    url: "https://www.tastingtable.com/1126515/simple-spaghetti-carbonara-recipe/",
    image:
      "https://www.tastingtable.com/img/gallery/simple-spaghetti-carbonara-recipe/l-intro-1670253292.jpg",
  },
  {
    label: "pasta",
    title:
      "Homemade Pasta Is Easier Than You Think (& You Only Need 4 Ingredients!)",
    publisher: "Budget Bytes",
    url: "https://www.budgetbytes.com/homemade-pasta/",
    image:
      "https://www.budgetbytes.com/wp-content/uploads/2026/12/Homemade-Pasta-Overhead.jpg",
  },
];

export const FIXTURE = {
  broadLabels: [
    "travel",
    "cooking",
    "shopping",
    "news",
    "sports",
    "entertainment",
    "technology",
    "health",
    "finance",
    "home",
    "other",
  ],

  pages: {
    "https://www.lonelyplanet.com/france/paris": PARIS,
    "https://www.louvre.fr/en/visit/hours-admission": PARIS,
    "https://www.timeout.com/paris/en/hotels": PARIS,
    "https://www.ratp.fr/en/titres-et-tarifs": PARIS,
    "https://www.accuweather.com/en/fr/paris/623/april-weather/623": PARIS,
    "https://www.parisaeroport.fr/en/passengers/access/paris-charles-de-gaulle/public-transport":
      PARIS,
    "https://www.sainte-chapelle.fr/en": PARIS,
    "https://www.toureiffel.paris/en/rates-opening-times": PARIS,
    "https://www.bbcgoodfood.com/recipes/cacio-e-pepe": PASTA,
    "https://www.seriouseats.com/pasta-carbonara-sauce-recipe": PASTA,
    "https://www.kingarthurbaking.com/recipes/fresh-pasta-recipe": PASTA,
    "https://www.bonappetit.com/gallery/weeknight-pasta-recipes": PASTA,
    "https://www.nytimes.com/wirecutter/reviews/best-pasta-maker/": PASTA,
    "https://www.simplyrecipes.com/recipes/fresh_basil_pesto/": PASTA,
    "https://www.bonappetit.com/story/how-to-salt-pasta-water": PASTA,
    "https://www.seriouseats.com/bucatini-all-amatriciana-recipe": PASTA,
    "https://www.bbcgoodfood.com/recipes/pasta-alla-norma": PASTA,
    "https://www.nike.com/air-force-1": SNEAKERS,
    "https://www.adidas.com/us/nmd-shoes": SNEAKERS,
    "https://www.zalando.co.uk/mens-shoes-sneakers/": SNEAKERS,
    "https://www.runnersworld.com/gear/a19663621/best-running-shoes/": SNEAKERS,
    "https://www.zappos.com/c/shoe-size-guide": SNEAKERS,
    "https://www.vans.com/en-us/shoes/old-skool-sneakers": SNEAKERS,
    "https://www.gq.com/story/best-white-sneakers": SNEAKERS,
    "https://www.on.com/en-us/products/cloud-sneakers": SNEAKERS,
    "https://www.footlocker.com/category/shoes/sneakers.html": SNEAKERS,
    "https://www.asics.com/us/en-us/retro-running-sneakers/": SNEAKERS,
    "https://www.wired.com/gallery/most-comfortable-sneakers/": SNEAKERS,
    "https://www.newbalance.com/574-core-sneakers/": SNEAKERS,
    "https://www.ecco.com/en-us/biom-leather-sneakers": SNEAKERS,
    "https://www.nordstrom.com/browse/shoes/white-leather-sneakers": SNEAKERS,
    "https://www.onitsukatiger.com/us/en-us/mexico-66-sneakers/": SNEAKERS,
    "https://www.realsimple.com/how-to-clean-sneakers": SNEAKERS,
    "https://www.puma.com/us/en/suede-classic-sneakers": SNEAKERS,
    "https://www.bbc.com/sport/football": FOOTBALL,
    "https://www.espn.com/soccer/": FOOTBALL,
    "https://mail.proton.me/u/0/inbox": OTHER,
    "https://www.chase.com/": OTHER,
    "https://weather.com/": OTHER,
  },

  // Keyed by query text, trimmed and lower-cased.
  searches: {
    "things to do in paris": PARIS,
    "paris hotels le marais": PARIS,
    "how to make fresh pasta": PASTA,
    "best white sneakers": SNEAKERS,
  },

  // Short activity titles for the section dots, keyed by specific label.
  sectionOrder: ["paris", "pasta", "sneakers"],
  navTitles: {
    paris: "Paris trip",
    pasta: "Cooking pasta",
    sneakers: "Shopping for sneakers",
  },

  // The word "See history" filters browsing history by, keyed by specific
  // label. A section without one uses its specific label.
  historyKeywords: {
    sneakers: "sneaker",
  },

  suggestedSearches: {
    paris: [
      "best day trips from Paris",
      "is the Paris Museum Pass worth it",
      "best croissants in Paris",
    ],
    pasta: [
      "how to cook pasta al dente",
      "easy tomato sauce from scratch",
      "which pasta shape for which sauce",
    ],
    sneakers: [
      "how to clean white sneakers",
      "white leather sneakers under $100",
      "most comfortable sneakers for walking",
    ],
  },

  stories: STORIES.map(({ label, ...story }) => ({
    ...story,
    ...STORY_LABELS[label],
  })),

  // Publishers with no /favicon.ico: the icon address their own pages declare.
  publisherIcons: {
    "www.mentalfloss.com":
      "https://images2.minutemediacdn.com/image/upload/v1635074903/frontier/favicons/MFFavicon_216ef394-60ef-4fac-9984-97a8819af760_400x.png",
    "www.tastingtable.com":
      "https://www.tastingtable.com/img/tasting-table-favicon-448x448.png",
    "www.kingarthurbaking.com":
      "https://www.kingarthurbaking.com/themes/custom/kaf_nextgenweb/favicon.ico",
  },

  widgets: [
    { id: "travel", broad: "travel", specific: "", fallback: "KayakCard" },
  ],
};
