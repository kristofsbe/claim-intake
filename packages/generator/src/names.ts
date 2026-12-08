/**
 * Pools for invented people, streets and companies. Cities and postcodes are
 * real Flemish/Brussels ones; street names are generic combinations, and every
 * person and company is fictional.
 */
import type { Language } from "@claim-intake/domain/Registry"
import type { Rng } from "./rng.ts"

export const firstNames: Record<Language, ReadonlyArray<string>> = {
  nl: [
    "Jan",
    "Pieter",
    "Lotte",
    "Sofie",
    "Wout",
    "Hanne",
    "Tom",
    "Els",
    "Bart",
    "Nele",
    "Koen",
    "An",
    "Joris",
    "Liesbeth",
    "Stijn",
    "Fien",
    "Ruben",
    "Marthe",
    "Dries",
    "Ilse",
    "Jens",
    "Sarah",
    "Thomas",
    "Lien",
    "Griet",
    "Maarten",
    "Annelies",
    "Wim",
    "Katrien",
    "Sander"
  ],
  fr: [
    "Julien",
    "Camille",
    "Sophie",
    "Nicolas",
    "Élise",
    "Antoine",
    "Manon",
    "Olivier",
    "Chloé",
    "Mathieu",
    "Isabelle",
    "Laurent",
    "Céline",
    "Pierre",
    "Aurélie",
    "Thibault",
    "Hélène",
    "Benoît",
    "Margaux",
    "Quentin"
  ],
  en: [
    "James",
    "Emma",
    "Oliver",
    "Charlotte",
    "Daniel",
    "Grace",
    "Michael",
    "Hannah",
    "Ben",
    "Laura",
    "Sean",
    "Megan",
    "Patrick",
    "Chloe",
    "Ingrid",
    "Marco"
  ]
}

export const lastNames: Record<Language, ReadonlyArray<string>> = {
  nl: [
    "Peeters",
    "Janssens",
    "Maes",
    "Jacobs",
    "Mertens",
    "Willems",
    "Claes",
    "Goossens",
    "Wouters",
    "De Smet",
    "Vermeulen",
    "Van den Broeck",
    "Pauwels",
    "Hermans",
    "Aerts",
    "Verhoeven",
    "Van Damme",
    "De Backer",
    "Coppens",
    "Lambrechts",
    "Verstraete",
    "Van Acker",
    "Bogaert",
    "De Wilde",
    "Smets",
    "Van Hove",
    "Cools",
    "Verbeke"
  ],
  fr: [
    "Dubois",
    "Lambert",
    "Dupont",
    "Martin",
    "Lejeune",
    "Renard",
    "Leroy",
    "Simon",
    "Fontaine",
    "Collin",
    "Gérard",
    "Lemaire",
    "Dumont",
    "Mercier",
    "Hubert",
    "Delvaux",
    "Masson",
    "Charlier",
    "Lecomte",
    "François"
  ],
  en: [
    "Thompson",
    "Walsh",
    "Murphy",
    "Carter",
    "Hughes",
    "Bennett",
    "O'Connor",
    "Fletcher",
    "Andersson",
    "Rossi",
    "Schmidt",
    "Novak",
    "Kelly",
    "Morgan",
    "Lindqvist",
    "Brennan"
  ]
}

export interface City {
  readonly postalCode: string
  readonly name: string
  readonly region: "flanders" | "brussels"
}

const flanders: ReadonlyArray<City> = [
  ["9000", "Gent"],
  ["2000", "Antwerpen"],
  ["2018", "Antwerpen"],
  ["3000", "Leuven"],
  ["8000", "Brugge"],
  ["2800", "Mechelen"],
  ["3500", "Hasselt"],
  ["8500", "Kortrijk"],
  ["9300", "Aalst"],
  ["9100", "Sint-Niklaas"],
  ["2500", "Lier"],
  ["2300", "Turnhout"],
  ["3600", "Genk"],
  ["8800", "Roeselare"],
  ["8400", "Oostende"],
  ["9800", "Deinze"],
  ["1700", "Dilbeek"],
  ["1800", "Vilvoorde"],
  ["1930", "Zaventem"],
  ["9200", "Dendermonde"],
  ["2440", "Geel"],
  ["3200", "Aarschot"],
  ["9820", "Merelbeke"],
  ["2650", "Edegem"],
  ["2600", "Berchem"],
  ["3080", "Tervuren"],
  ["3090", "Overijse"]
].map(([postalCode, name]) => ({ postalCode: postalCode as string, name: name as string, region: "flanders" }))

const brussels: ReadonlyArray<City> = [
  ["1000", "Bruxelles"],
  ["1050", "Ixelles"],
  ["1040", "Etterbeek"],
  ["1030", "Schaerbeek"],
  ["1180", "Uccle"],
  ["1200", "Woluwe-Saint-Lambert"],
  ["1150", "Woluwe-Saint-Pierre"],
  ["1060", "Saint-Gilles"],
  ["1190", "Forest"],
  ["1170", "Watermael-Boitsfort"],
  ["1160", "Auderghem"],
  ["1080", "Molenbeek-Saint-Jean"]
].map(([postalCode, name]) => ({ postalCode: postalCode as string, name: name as string, region: "brussels" }))

export const citiesFor = (language: Language): ReadonlyArray<City> =>
  language === "nl" ? flanders : language === "fr" ? brussels : [...brussels.slice(3, 9), ...flanders.slice(24)]

const nlStreetStems = [
  "Linde",
  "Beuken",
  "Eiken",
  "Molen",
  "Kapel",
  "Hoeve",
  "Zonne",
  "Wilgen",
  "Berken",
  "Klaver",
  "Vlinder",
  "Meidoorn",
  "Populieren",
  "Kastanje",
  "Hazel",
  "Leeuweriken",
  "Duiven",
  "Akker",
  "Brem",
  "Heide",
  "Vijver",
  "Bosrand",
  "Notelaar",
  "Esdoorn",
  "Merel",
  "Kievit",
  "Boomgaard",
  "Distel",
  "Weide",
  "Zilverberk"
]
const nlStreetSuffixes = ["straat", "laan", "dreef", "weg", "hof", "pad"]

const frStreetTypes = ["Rue", "Avenue", "Clos", "Drève", "Square"]
const frStreetNames = [
  "des Tilleuls",
  "des Glycines",
  "du Vieux Moulin",
  "de la Clairière",
  "des Hêtres",
  "des Alouettes",
  "du Verger",
  "des Peupliers",
  "des Lilas",
  "des Mésanges",
  "du Ruisseau",
  "des Bouleaux",
  "des Coquelicots",
  "de l'Orée",
  "des Pinsons",
  "du Bois Joli",
  "des Aubépines",
  "des Sorbiers"
]

export const streetFor = (rng: Rng, city: City): string => {
  const number = rng.chance(0.15)
    ? `${rng.int(1, 140)}${rng.pick(["A", "B", " bus 2", " bus 3"])}`
    : `${rng.int(1, 180)}`
  if (city.region === "brussels") return `${rng.pick(frStreetTypes)} ${rng.pick(frStreetNames)} ${number}`
  return `${rng.pick(nlStreetStems)}${rng.pick(nlStreetSuffixes)} ${number}`
}

export const asciiSlug = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")

export const emailDomains = ["mail.example", "telenet.example", "proximus.example", "skynet.example", "webpost.example"]

export const mobilePhone = (rng: Rng): string =>
  `+32 4${rng.int(70, 99)} ${String(rng.int(10, 99))} ${String(rng.int(10, 99))} ${String(rng.int(10, 99))}`

export const landlinePhone = (rng: Rng, postalCode: string): string => {
  const zone = postalCode.startsWith("1")
    ? "02"
    : postalCode.startsWith("2")
      ? "03"
      : postalCode.startsWith("9")
        ? "09"
        : "016"
  return zone.length === 2
    ? `${zone} ${rng.int(200, 799)} ${rng.int(10, 99)} ${rng.int(10, 99)}`
    : `${zone} ${rng.int(20, 79)} ${rng.int(10, 99)} ${rng.int(10, 99)}`
}

export interface InstallerSeed {
  readonly company: string
  readonly domain: string
  readonly language: Language
  readonly city: City
}

export const installerSeeds: ReadonlyArray<InstallerSeed> = [
  {
    company: "Vercammen Warmtetechniek BV",
    domain: "vercammen-warmte.example",
    language: "nl",
    city: { postalCode: "9000", name: "Gent", region: "flanders" }
  },
  {
    company: "Thermo Peeters & Zonen BV",
    domain: "thermopeeters.example",
    language: "nl",
    city: { postalCode: "2800", name: "Mechelen", region: "flanders" }
  },
  {
    company: "Klimaatcomfort Maes BV",
    domain: "klimaatcomfort-maes.example",
    language: "nl",
    city: { postalCode: "3500", name: "Hasselt", region: "flanders" }
  },
  {
    company: "De Smet Installaties BV",
    domain: "desmet-installaties.example",
    language: "nl",
    city: { postalCode: "8500", name: "Kortrijk", region: "flanders" }
  },
  {
    company: "Polderklimaat Vlaanderen BV",
    domain: "polderklimaat.example",
    language: "nl",
    city: { postalCode: "8800", name: "Roeselare", region: "flanders" }
  },
  {
    company: "Installatiebedrijf Wouters BV",
    domain: "wouters-install.example",
    language: "nl",
    city: { postalCode: "3000", name: "Leuven", region: "flanders" }
  },
  {
    company: "Warmtehuis Antwerpen BV",
    domain: "warmtehuis.example",
    language: "nl",
    city: { postalCode: "2018", name: "Antwerpen", region: "flanders" }
  },
  {
    company: "Chauffage Lambert SRL",
    domain: "chauffage-lambert.example",
    language: "fr",
    city: { postalCode: "1180", name: "Uccle", region: "brussels" }
  },
  {
    company: "Éco-Thermie Bruxelles SRL",
    domain: "ecothermie.example",
    language: "fr",
    city: { postalCode: "1030", name: "Schaerbeek", region: "brussels" }
  },
  {
    company: "Renard Climatisation SRL",
    domain: "renard-clim.example",
    language: "fr",
    city: { postalCode: "1160", name: "Auderghem", region: "brussels" }
  },
  {
    company: "Brussels Heat Solutions SRL",
    domain: "brusselsheat.example",
    language: "en",
    city: { postalCode: "1040", name: "Etterbeek", region: "brussels" }
  },
  {
    company: "GreenLoop HVAC BV",
    domain: "greenloop-hvac.example",
    language: "en",
    city: { postalCode: "3080", name: "Tervuren", region: "flanders" }
  }
]
