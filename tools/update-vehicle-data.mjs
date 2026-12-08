#!/usr/bin/env node
/**
 * Rebuilds public/cars/<year>.csv (the Year/Make/Model/Style pick lists) for recent
 * model years from official U.S. government data:
 *
 *  1. EPA / DOE fuel economy database (https://www.fueleconomy.gov/feg/download.shtml).
 *     Every light-duty vehicle certified for sale in the U.S. is listed, with its EPA size class.
 *     This is the source of every model in the generated files except the ones in item 2.
 *  2. NHTSA vPIC, manufacturer-submitted VIN data (https://vpic.nhtsa.dot.gov/api/).
 *     Used for two things, and a model is added only if vPIC lists it for that model year:
 *     - the models in VPIC_SUPPLEMENT below: heavy-duty pickups and full-size vans (which EPA
 *       does not rate) and versions EPA files under another model (e.g. "Escalade ESV");
 *     - models EPA lists for an adjacent model year but not this one (e.g. EPA files the
 *       2025 Cadillac OPTIQ under 2026).
 *
 * Where a model name already exists in the app's data (for example "MAZDA3", "Yukon XL",
 * "RAV4 Hybrid"), that spelling and its body styles are reused, so names stay consistent
 * from year to year and a saved car keeps its model when its year changes.
 *
 * Usage:
 *   node tools/update-vehicle-data.mjs                  rebuild 2024 through the newest EPA model year
 *   node tools/update-vehicle-data.mjs --years 2025-2027
 *   node tools/update-vehicle-data.mjs --dry-run        report what would change, write nothing
 *   node tools/update-vehicle-data.mjs --verbose        also list the models added, removed and taken from vPIC
 *   node tools/update-vehicle-data.mjs --refresh        download the sources again even if the cache is fresh
 *   node tools/update-vehicle-data.mjs --fill-makes 2020,2023
 *       for those (older) years, keep every existing row and add EPA's models only for
 *       makes the year is missing entirely
 *
 * Downloads are cached for a day in .cache/vehicle-data (git-ignored). EPA adds a model year's vehicles
 * as they are certified, so re-run this every few months to pick up new models.
 * When a new model year appears, also raise lastModelYear in scripts/carOptions.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CARS_DIR = path.join(ROOT, "public", "cars");
const EPA_URL = "https://www.fueleconomy.gov/feg/epadata/vehicles.csv";
const VPIC_URL = "https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMakeYear/make";
const DEFAULT_FIRST_YEAR = 2024;
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Model names from the app's files for these years are used to keep spellings consistent.
const KNOWN_NAMES_SINCE = 2016;

// Body styles the app understands (see carIcon in scripts/car.ts), in display order.
const STYLE_ORDER = ["Sedan", "Coupe", "Convertible", "Hatchback", "Wagon", "SUV", "Pickup", "Van/Minivan"];
const CAR_STYLES = new Set(["Sedan", "Coupe", "Convertible", "Hatchback", "Wagon"]);

// EPA make names that differ from the app's spelling. Others are matched case-insensitively
// against makes already in the app (e.g. EPA "Mazda" -> app "MAZDA").
const MAKE_ALIASES = {
  "bugatti rimac": "Bugatti",
  "ineos automotive": "INEOS",
  "mclaren automotive": "McLaren",
  "ruf automobile": "RUF",
};

// Product lines EPA files under a broader base model that are sold as separate models.
// Listed here so the EPA model name maps to them (e.g. EPA "Wagoneer S AWD" -> "Wagoneer S").
const EXTRA_MODEL_NAMES = {
  Bentley: ["Continental GTC"],
  Jeep: ["Wagoneer S"],
};

// EPA base models that cover a family of separately sold models, split by the number that
// follows (BMW "M" -> M2, M3, M4 ...; Audi "RS" -> RS 3, RS 5 ...).
const FAMILY_BASE_MODELS = {
  BMW: ["M"],
  Audi: ["RS"],
};

// EPA names that differ from the name the model is sold under.
const NAME_OVERRIDES = {
  Audi: { "S e-tron": "S e-tron GT" },
  MAZDA: { "3": "MAZDA3", "MX-5": "MX-5 Miata" },
  Maserati: { Grancabrio: "GranCabrio" },
  Volkswagen: { GLI: "Jetta GLI", GTI: "Golf GTI" },
};

// Body styles that neither EPA's size classes nor the app's earlier data get right.
const STYLE_OVERRIDES = {
  Bentley: { "Continental GT": ["Coupe"], "Continental GTC": ["Convertible"] },
  Bugatti: { Mistral: ["Convertible"] },
  Cadillac: { Celestiq: ["Sedan"] },
  Ferrari: { "296 GTS": ["Convertible"], Purosangue: ["SUV"] },
  Ford: { Mustang: ["Coupe", "Convertible"] },
  Maserati: { GranCabrio: ["Convertible"] },
};

// [app make, vPIC make, vPIC model names, app model name, body styles]
const VPIC_SUPPLEMENT = [
  ["Chevrolet", "Chevrolet", ["Silverado HD"], "Silverado HD", ["Pickup"]],
  ["Chevrolet", "Chevrolet", ["Express"], "Express", ["Van/Minivan"]],
  ["GMC", "GMC", ["Sierra HD"], "Sierra HD", ["Pickup"]],
  ["GMC", "GMC", ["Savana"], "Savana", ["Van/Minivan"]],
  ["Ford", "Ford", ["F-250"], "F250 Super Duty", ["Pickup"]],
  ["Ford", "Ford", ["F-350"], "F350 Super Duty", ["Pickup"]],
  ["Ford", "Ford", ["F-450"], "F450 Super Duty", ["Pickup"]],
  ["Ford", "Ford", ["Transit"], "Transit", ["Van/Minivan"]],
  ["Ford", "Ford", ["Expedition MAX"], "Expedition MAX", ["SUV"]],
  ["Ram", "Ram", ["2500"], "2500", ["Pickup"]],
  ["Ram", "Ram", ["3500"], "3500", ["Pickup"]],
  ["Ram", "Ram", ["ProMaster 1500", "ProMaster 2500", "ProMaster 3500"], "ProMaster", ["Van/Minivan"]],
  ["Mercedes-Benz", "Mercedes-Benz", ["Sprinter"], "Sprinter", ["Van/Minivan"]],
  ["Mercedes-Benz", "Mercedes-Benz", ["eSprinter"], "eSprinter", ["Van/Minivan"]],
  ["Cadillac", "Cadillac", ["Escalade ESV"], "Escalade ESV", ["SUV"]],
  ["Cadillac", "Cadillac", ["Escalade IQ"], "Escalade IQ", ["SUV"]],
  ["Cadillac", "Cadillac", ["Escalade IQL"], "Escalade IQL", ["SUV"]],
  ["Genesis", "Genesis", ["GV80 Coupe"], "GV80 Coupe", ["SUV"]],
  ["Lincoln", "Lincoln", ["Navigator L"], "Navigator L", ["SUV"]],
];

// Words in EPA model names that identify a car's body style.
const BODY_KEYWORDS = [
  [/\b(convertible|cabriolet|cabrio|roadster|spyder|spider|volante|drophead)\b/i, "Convertible"],
  [/\b(wagon|avant|estate|allroad|all-terrain|sport turismo|cross turismo|shooting brake)\b/i, "Wagon"],
  [/\b(hatchback|sportback|liftback|5-door|5dr)\b/i, "Hatchback"],
  [/\b(sedan|4-door|4dr)\b/i, "Sedan"],
  [/(?<!gran )\bcoupe\b|\b(2-door|2dr)\b/i, "Coupe"],
];

// ---------------------------------------------------------------------------------------------

const args = parseArgs(process.argv.slice(2));
const cacheDir = path.resolve(ROOT, args.cache ?? path.join(".cache", "vehicle-data"));

await main();

async function main() {
  fs.mkdirSync(cacheDir, { recursive: true });
  const epaRows = await loadEpa();
  const newestEpaYear = Math.max(...epaRows.map((r) => r.year));
  const [firstYear, lastYear] = args.years ?? [DEFAULT_FIRST_YEAR, newestEpaYear];

  const existing = loadExistingFiles();
  const known = buildKnownNames(existing);
  const makeSpelling = buildMakeSpelling(existing);

  // Base models EPA has listed with both electric and non-electric versions (in any year),
  // e.g. "Macan", so the electric one keeps its own name ("Macan Electric") in every year.
  const evKinds = new Map();
  for (const r of epaRows) {
    const key = `${r.make}|${r.baseModel}`;
    evKinds.set(key, (evKinds.get(key) ?? new Set()).add(r.isEv));
  }
  const mixedBaseModels = new Set([...evKinds].filter(([, kinds]) => kinds.size > 1).map(([key]) => key));

  // Pass 1: every model EPA lists for each year. Repeated until the names settle, because a name
  // made for one year (e.g. 2024 "SF90 Spider") is a known name for the others, as it will be on
  // the next run; this keeps re-running the script on its own output from changing anything.
  let built = new Map();
  for (let round = 1; round <= 4; round++) {
    const next = new Map();
    for (let year = firstYear; year <= lastYear; year++) {
      const rows = epaRows.filter((r) => r.year === year);
      if (rows.length === 0) round === 1 && console.warn(`${year}: no EPA data, skipped`);
      else next.set(year, buildYear(year, rows, known, makeSpelling, mixedBaseModels));
    }
    const settled = sameModels(built, next);
    built = next;
    if (settled) break;
    for (const models of built.values()) {
      for (const row of models.values()) {
        const entry = knownEntry(known, row.make, row.model);
        entry.name ??= row.model;
        entry.stylesByYear.set(row.year, row.styles);
      }
    }
  }

  // Pass 2: NHTSA vPIC, for models EPA does not rate or does not list for every year they were sold.
  for (const [year, models] of built) {
    await addVpicSupplement(year, models);
    await addVpicConfirmed(year, models, built, existing.get(year) ?? [], known);
  }

  for (const [year, models] of built) {
    const output = [...models.values()].sort(compareRows);
    report(year, output, existing.get(year) ?? []);
    if (!args.dryRun) writeYear(year, output);
  }

  // Older years keep their rows; only makes missing from a year entirely are added, and only
  // makes the app lists in other years (this skips upfitters and fleet-only makes in EPA's data).
  const appMakes = new Set(
    [...existing.values(), ...[...built.values()].map((m) => [...m.values()])].flat().map((r) => r.make.toLowerCase())
  );
  // Spellings from every year, so e.g. a 2012 Saab reuses the app's 2011 name "9-4X".
  const allYearsKnown = args.fillMakes ? buildKnownNames(existing, 0) : undefined;
  for (const year of args.fillMakes ?? []) {
    const rows = epaRows.filter((r) => r.year === year);
    const before = existing.get(year) ?? [];
    const present = new Set(before.map((r) => r.make.toLowerCase()));
    const additions = [...buildYear(year, rows, allYearsKnown, makeSpelling, mixedBaseModels).values()].filter(
      (r) => appMakes.has(r.make.toLowerCase()) && !present.has(r.make.toLowerCase())
    );
    // Insert each added make in alphabetical position without reordering the existing rows.
    const output = [...before];
    for (const make of [...new Set(additions.map((r) => r.make))].sort(compareText)) {
      const at = output.findIndex((r) => compareText(r.make, make) > 0);
      output.splice(at === -1 ? output.length : at, 0, ...additions.filter((r) => r.make === make).sort(compareRows));
    }
    report(year, output, before);
    if (!args.dryRun) writeYear(year, output);
  }

  const carOptions = fs.readFileSync(path.join(ROOT, "scripts", "carOptions.ts"), "utf8");
  const appLast = Number(/lastModelYear\s*=\s*(\d{4})/.exec(carOptions)?.[1]);
  if (appLast && appLast < lastYear) {
    console.warn(`\nNote: scripts/carOptions.ts lastModelYear is ${appLast}; raise it to ${lastYear} so the new year can be picked.`);
  }
}

// --- Sources ---------------------------------------------------------------------------------

async function loadEpa() {
  const file = path.join(cacheDir, "epa-vehicles.csv");
  if (needsDownload(file)) {
    console.log(`Downloading ${EPA_URL}`);
    fs.writeFileSync(file, await fetchText(EPA_URL));
  }
  const [header, ...data] = parseCsv(fs.readFileSync(file, "utf8"));
  const col = Object.fromEntries(header.map((name, i) => [name, i]));
  for (const name of ["year", "make", "model", "baseModel", "VClass", "atvType"]) {
    if (!(name in col)) throw new Error(`EPA file is missing the ${name} column`);
  }
  const num = (row, name) => Number(row[col[name]]) || 0;
  return data
    .filter((row) => row.length === header.length)
    .map((row) => ({
      year: Number(row[col.year]),
      make: row[col.make].trim(),
      model: row[col.model].trim(),
      baseModel: (row[col.baseModel] || row[col.model]).trim(),
      vClass: row[col.VClass].trim(),
      isEv: row[col.atvType] === "EV",
      hatchVolume: num(row, "hlv") + num(row, "hpv"),
      twoDoorVolume: num(row, "lv2") + num(row, "pv2"),
      fourDoorVolume: num(row, "lv4") + num(row, "pv4"),
    }));
}

async function vpicModels(make, year) {
  const file = path.join(cacheDir, `vpic-${make.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${year}.json`);
  if (needsDownload(file)) {
    const url = `${VPIC_URL}/${encodeURIComponent(make)}/modelyear/${year}?format=json`;
    console.log(`Downloading ${url}`);
    fs.writeFileSync(file, await fetchText(url));
  }
  const results = JSON.parse(fs.readFileSync(file, "utf8")).Results ?? [];
  // vPIC matches make names by substring ("Ram" also returns "Tram ..."), so keep exact matches only.
  return new Set(
    results
      .filter((r) => r.Make_Name?.toLowerCase() === make.toLowerCase())
      .map((r) => r.Model_Name.trim().toLowerCase())
  );
}

function needsDownload(file) {
  return args.refresh || !fs.existsSync(file) || Date.now() - fs.statSync(file).mtimeMs > CACHE_MAX_AGE_MS;
}

async function fetchText(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": "CentsPer vehicle data updater" } });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      return await response.text();
    } catch (error) {
      if (attempt >= 3) throw new Error(`Could not download ${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

// --- The app's existing data ----------------------------------------------------------------

function loadExistingFiles() {
  const byYear = new Map();
  for (const file of fs.readdirSync(CARS_DIR)) {
    const match = /^(\d{4})\.csv$/.exec(file);
    if (!match) continue;
    const [, ...rows] = parseCsv(fs.readFileSync(path.join(CARS_DIR, file), "utf8"));
    byYear.set(
      Number(match[1]),
      rows
        .filter((r) => r.length >= 3)
        .map(([year, make, model, styles]) => ({
          year: Number(year),
          make,
          model,
          styles: styles ? JSON.parse(styles) : [],
        }))
    );
  }
  return byYear;
}

// For each make: normalized model name -> { name (latest spelling), styles by year }.
function buildKnownNames(existing, since = KNOWN_NAMES_SINCE) {
  const known = new Map();
  const years = [...existing.keys()].filter((y) => y >= since).sort((a, b) => a - b);
  for (const year of years) {
    for (const row of existing.get(year)) {
      const entry = knownEntry(known, row.make, row.model);
      entry.name = row.model;
      if (row.styles.length) entry.stylesByYear.set(year, row.styles);
    }
  }
  for (const [make, names] of Object.entries(EXTRA_MODEL_NAMES)) {
    for (const name of names) knownEntry(known, make, name).name ??= name;
  }
  return known;
}

function knownEntry(known, make, model) {
  const makeKey = make.toLowerCase();
  if (!known.has(makeKey)) known.set(makeKey, new Map());
  const names = known.get(makeKey);
  const key = normalize(model);
  if (!names.has(key)) names.set(key, { name: undefined, stylesByYear: new Map() });
  return names.get(key);
}

function buildMakeSpelling(existing) {
  const spelling = new Map();
  for (const year of [...existing.keys()].sort((a, b) => a - b)) {
    for (const row of existing.get(year)) spelling.set(row.make.toLowerCase(), row.make);
  }
  for (const [epa, app] of Object.entries(MAKE_ALIASES)) spelling.set(epa, app);
  return spelling;
}

// --- Building a model year -------------------------------------------------------------------

function sameModels(a, b) {
  const names = (built) =>
    [...built.values()].flatMap((m) => [...m.values()].map((r) => `${r.year}|${r.make}|${r.model}|${r.styles}`)).sort().join("\n");
  return a.size === b.size && names(a) === names(b);
}

function buildYear(year, rows, known, makeSpelling, mixedBaseModels) {
  const groups = new Map();
  for (const r of rows) {
    const make = makeSpelling.get(r.make.toLowerCase()) ?? r.make;
    const isMixed = mixedBaseModels.has(`${r.make}|${r.baseModel}`);
    const model = modelName(make, r, isMixed, known.get(make.toLowerCase()));
    const key = `${make.toLowerCase()}|${normalize(model)}`;
    if (!groups.has(key)) groups.set(key, { make, model, configs: [] });
    groups.get(key).configs.push(r);
  }

  const models = new Map();
  for (const [key, group] of groups) {
    const entry = known.get(group.make.toLowerCase())?.get(normalize(group.model));
    const knownStyles = entry ? stylesNearestYear(entry.stylesByYear, year) : undefined;
    models.set(key, {
      year,
      make: group.make,
      model: group.model,
      styles:
        STYLE_OVERRIDES[group.make]?.[group.model] ??
        (knownStyles ? withKeywordStyles(knownStyles, group.configs) : stylesFromEpa(group.configs)),
      source: "EPA",
    });
  }
  return models;
}

function modelName(make, row, isMixed, knownNames = new Map()) {
  const { model } = row;
  // EPA sometimes puts the drivetrain in the base model ("Tonale eAWD").
  let base = row.baseModel.replace(/(\s+(e?AWD|FWD|RWD|[24]WD|4x4))+$/i, "");

  // EPA occasionally combines two lines in one base model, e.g. "Golf/GTI".
  if (base.includes("/")) {
    base = base.split("/").find((part) => startsWithWords(model, part.trim())) ?? base;
  }
  if (FAMILY_BASE_MODELS[make]?.includes(base)) {
    const family = new RegExp(`^${escapeRegex(base)}(\\s?)(\\d+)\\b`).exec(model);
    if (family) base = `${base}${family[1]}${family[2]}`;
  }
  // EPA sometimes files a differently named model under a base model ("GR Corolla" under "Corolla").
  const modelStartsWithBase = startsWithWords(model, base);
  base = knownSpelling(knownNames, base) ?? base;

  // Electric versions sold under their own name, e.g. "Macan Electric", "Silverado EV".
  if (isMixed && row.isEv && /\b(EV|Electric)\b/i.test(model) && !/\b(EV|Electric)\b/i.test(base)) {
    const preferred = [`${base} EV`, `${base} Electric`].find((name) => knownSpelling(knownNames, name));
    base = preferred ?? `${base} ${/\bEV\b/i.test(model) ? "EV" : "Electric"}`;
  }
  // Mercedes-Benz lists EQE/EQS sedans and SUVs under one base model.
  if (/\(SUV\)/i.test(model) && !/\bSUV\b/i.test(base)) base = `${base} SUV`;

  base = NAME_OVERRIDES[make]?.[base] ?? base;

  // The longest name the app already uses that the EPA model name starts with,
  // as long as it is at least as specific as the base model (e.g. "Yukon XL", "Corolla Hatchback").
  const baseKey = normalize(base);
  const words = tokens(model);
  for (let n = words.length; n > 0; n--) {
    const key = words.slice(0, n).join("");
    if ((key.startsWith(baseKey) || !modelStartsWithBase) && knownNames.get(key)?.name) {
      return knownNames.get(key).name;
    }
  }
  return knownSpelling(knownNames, base) ?? matchWordCasing(knownNames, base);
}

// The app's spelling of a model name, if it has one ("GR 86" -> "GR86", "GLA-Class" -> "GLA").
function knownSpelling(knownNames, name) {
  for (const key of [normalize(name), normalize(name.replace(/-Class\b/i, ""))]) {
    if (knownNames.get(key)?.name) return knownNames.get(key).name;
  }
  return undefined;
}

// New names follow the casing the app already uses for the same word ("Ioniq 9" -> "IONIQ 9").
function matchWordCasing(knownNames, name) {
  const casing = new Map();
  for (const { name: knownName } of knownNames.values()) {
    for (const word of knownName?.split(/\s+/) ?? []) casing.set(word.toLowerCase(), word);
  }
  return name
    .split(/\s+/)
    .map((word) => casing.get(word.toLowerCase()) ?? word)
    .join(" ");
}

function stylesNearestYear(stylesByYear, year) {
  const years = [...stylesByYear.keys()];
  const before = years.filter((y) => y <= year);
  if (before.length) return stylesByYear.get(Math.max(...before));
  if (years.length) return stylesByYear.get(Math.min(...years));
  return undefined;
}

// Known styles plus any car body style an EPA model name states outright (e.g. "430i Convertible").
function withKeywordStyles(styles, configs) {
  if (!styles.some((s) => CAR_STYLES.has(s))) return styles;
  const result = [...styles];
  for (const config of configs) {
    if (!isCarClass(config.vClass)) continue;
    for (const style of keywordStyles(config.model)) {
      if (!result.includes(style)) result.push(style);
    }
  }
  return result;
}

function stylesFromEpa(configs) {
  const styles = new Set();
  for (const c of configs) {
    if (/pickup/i.test(c.vClass)) styles.add("Pickup");
    else if (/minivan|\bvans?\b/i.test(c.vClass)) styles.add("Van/Minivan");
    else if (/sport utility/i.test(c.vClass)) styles.add("SUV");
    else if (isCarClass(c.vClass)) {
      const fromName = keywordStyles(c.model);
      if (fromName.length) fromName.forEach((s) => styles.add(s));
      else if (/station wagon/i.test(c.vClass)) styles.add("SUV"); // EPA files most small crossovers as station wagons
      else if (c.hatchVolume > 0) styles.add("Hatchback");
      else if (c.twoDoorVolume > 0 || /two seaters/i.test(c.vClass)) styles.add("Coupe");
      else styles.add("Sedan");
    }
  }
  // EPA's "special purpose vehicle" class covers cargo vans and some SUVs (e.g. VinFast).
  if (styles.size === 0) {
    styles.add(configs.some((c) => /\b(van|cargo|passenger)\b/i.test(c.model)) ? "Van/Minivan" : "SUV");
  }
  return STYLE_ORDER.filter((s) => styles.has(s));
}

function keywordStyles(model) {
  return BODY_KEYWORDS.filter(([pattern]) => pattern.test(model)).map(([, style]) => style);
}

function isCarClass(vClass) {
  return /cars|two seaters|station wagons/i.test(vClass);
}

// A model EPA lists for the year before or after (or the app already had for this year) is kept
// for this year too when NHTSA's vPIC lists it for this model year, e.g. the 2025 Cadillac OPTIQ,
// which EPA lists only under 2026.
async function addVpicConfirmed(year, models, built, existingRows, known) {
  const candidates = new Map();
  for (const neighbor of [built.get(year - 1), built.get(year + 1)]) {
    for (const [key, row] of neighbor ?? []) if (row.source === "EPA") candidates.set(key, row);
  }
  for (const row of existingRows) {
    const key = `${row.make.toLowerCase()}|${normalize(row.model)}`;
    if (!candidates.has(key)) candidates.set(key, { ...row, styles: stylesForExisting(row, built, known) });
  }
  for (const [key, row] of candidates) {
    if (models.has(key)) continue;
    // vPIC names are often broader than EPA's: skip "DBX" when the year already has "DBX 707".
    const broader = [...models.values()].some(
      (m) => m.make === row.make && startsWithWords(m.model, row.model)
    );
    if (broader) continue;
    const listed = await vpicModels(row.make, year);
    const names = new Set([...listed].flatMap((name) => vpicKeys(name)));
    if (names.has(normalize(row.model))) {
      models.set(key, { year, make: row.make, model: row.model, styles: row.styles, source: "NHTSA vPIC" });
    }
  }
}

// vPIC spells some names differently ("GLA-Class", "EQS-Class Sedan", "RAV4 Prime (PHEV)").
function vpicKeys(name) {
  const plain = name.replace(/\s*\(.*?\)\s*/g, " ").replace(/-Class\b/gi, "").trim();
  return [normalize(name), normalize(plain), normalize(plain.replace(/\s+Sedan$/i, ""))];
}

// Styles for a row that existed in the app without any (2024 and later files had none).
function stylesForExisting(row, built, known) {
  if (row.styles.length) return row.styles;
  const key = `${row.make.toLowerCase()}|${normalize(row.model)}`;
  for (const models of built.values()) if (models.get(key)?.styles.length) return models.get(key).styles;
  const entry = known.get(row.make.toLowerCase())?.get(normalize(row.model));
  return (entry && stylesNearestYear(entry.stylesByYear, row.year)) ?? [];
}

async function addVpicSupplement(year, models) {
  for (const [make, vpicMake, vpicNames, model, styles] of VPIC_SUPPLEMENT) {
    const key = `${make.toLowerCase()}|${normalize(model)}`;
    if (models.has(key)) continue;
    const listed = await vpicModels(vpicMake, year);
    if (vpicNames.some((name) => listed.has(name.toLowerCase()))) {
      models.set(key, { year, make, model, styles, source: "NHTSA vPIC" });
    }
  }
}

// --- Output ----------------------------------------------------------------------------------

function compareRows(a, b) {
  return compareText(a.make, b.make) || compareText(a.model, b.model);
}

function compareText(a, b) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

function writeYear(year, rows) {
  const lines = ["year,make,model,body_styles"];
  for (const r of rows) {
    const styles = r.styles.length ? JSON.stringify(r.styles).replaceAll('","', '", "') : "";
    lines.push([String(year), csvField(r.make), csvField(r.model), `"${styles.replaceAll('"', '""')}"`].join(","));
  }
  fs.writeFileSync(path.join(CARS_DIR, `${year}.csv`), lines.join("\r\n") + "\r\n");
}

function csvField(value) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function report(year, rows, before) {
  const label = (r) => `${r.make} ${r.model}`;
  const now = new Set(rows.map((r) => `${r.make.toLowerCase()}|${r.model.toLowerCase()}`));
  const was = new Set(before.map((r) => `${r.make.toLowerCase()}|${r.model.toLowerCase()}`));
  const added = rows.filter((r) => !was.has(`${r.make.toLowerCase()}|${r.model.toLowerCase()}`));
  const removed = before.filter((r) => !now.has(`${r.make.toLowerCase()}|${r.model.toLowerCase()}`));
  const fromVpic = rows.filter((r) => r.source === "NHTSA vPIC");
  const makes = new Set(rows.map((r) => r.make)).size;
  console.log(
    `\n${year}: ${rows.length} models from ${makes} makes (${fromVpic.length} from vPIC); ` +
      `was ${before.length}. +${added.length} / -${removed.length}`
  );
  if (args.verbose) {
    if (added.length) console.log(`  added:   ${added.map(label).join(" | ")}`);
    if (removed.length) console.log(`  removed: ${removed.map(label).join(" | ")}`);
    if (fromVpic.length) console.log(`  vPIC:    ${fromVpic.map(label).join(" | ")}`);
  }
}

// --- Helpers ---------------------------------------------------------------------------------

function tokens(text) {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function normalize(text) {
  return tokens(text).join("");
}

function startsWithWords(text, prefix) {
  const t = tokens(text);
  const p = tokens(prefix);
  return p.length > 0 && p.every((word, i) => t[i] === word);
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF line endings.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') (field += '"'), i++;
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field), rows.push(row), (row = []), (field = "");
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows;
}

function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") result.dryRun = true;
    else if (arg === "--refresh") result.refresh = true;
    else if (arg === "--verbose") result.verbose = true;
    else if (arg === "--cache") result.cache = argv[++i];
    else if (arg === "--fill-makes") result.fillMakes = String(argv[++i]).split(",").map(Number);
    else if (arg === "--years") {
      const [from, to = from] = String(argv[++i]).split("-").map(Number);
      if (!from || !to || from > to) throw new Error("--years expects a year or a range like 2024-2027");
      result.years = [from, to];
    } else throw new Error(`Unknown argument ${arg}`);
  }
  return result;
}
