"use strict";

// What the catalogue keeps of a show, as an e2e spec seeds it so a
// play with the video sources switched on can be placed with the
// backend kept off the network.
//
// With the switch on, a play naming a Kitsu entry is the video
// sources': before any source is asked, the backend reads where the
// show is asked for by number (backend/src/foundation): its
// MyAnimeList number from Kitsu's mappings, Kitsu's entry for it, and
// where its episodes sit on that number's entry. Each read keeps its
// answer in the profile's cache, and the next play reads the kept row
// and asks nobody. A test launch reaches no host beyond this machine,
// so a spec writes those rows itself (catalogueRows, seedCatalogue),
// beside the running backend, as the replay rows are written
// (e2e-replay.cjs): the show's mappings, the catalogue's own copy of
// its entry, and its filing, alone on its entry.
//
// The keys and bodies are e2e/fixtures/catalogue-rows.json's, which
// the backend's tests hold to what it reads
// (backend/src/foundation/e2e_rows_test.rs); its sample is what this
// file writes for the sample's show, which this file's tests hold.
//
// Beside them, what hianime's memory keeps of a show it listed with a
// recap after its last episode (hianimeMemoryRows, seedHianimeMemory):
// e2e/fixtures/hianime-memory.json's rows, held to what the backend
// reads by backend/src/sources/hianime/e2e_memory_test.rs. A spec
// that shows the recap while hianime cannot be asked seeds them, since
// hianime's stand-in serves no listing to learn them from.
//
// Test infrastructure only; nothing in the app requires it.

const ROWS = require("../e2e/fixtures/catalogue-rows.json");
const MEMORY = require("../e2e/fixtures/hianime-memory.json");
const { metadataDb, seedReplay } = require("./e2e-replay.cjs");

/**
 * The rows that place Kitsu's `kitsu` show on MyAnimeList entry `mal`,
 * alone there, with AniList media `anilist` mapped beside it, and
 * Kitsu's entry for it: `entry`'s fields over the fixture's, the id
 * the show's own. `[{ key, body }]`, each body the JSON value the row
 * holds.
 */
function catalogueRows({ kitsu, mal, anilist, entry = {} }) {
  const fill = (template) => template.replace("{kitsu}", kitsu).replace("{mal}", String(mal));
  return [
    { key: fill(ROWS.external_ids.key), body: { mal, anilist, cover: false } },
    { key: fill(ROWS.entry.key), body: { ...ROWS.entry.body, ...entry, id: kitsu } },
    { key: fill(ROWS.filing.key), body: ROWS.filing.body },
  ];
}

/** Writes catalogueRows(show) into the cache under the profile's
 *  `XDG_CACHE_HOME` (`cacheHome`), fresh as of now. */
function seedCatalogue(cacheHome, show) {
  const db = metadataDb(cacheHome);
  for (const { key, body } of catalogueRows(show)) seedReplay(db, key, body);
}

/** hianime's memory of Kitsu's `kitsu` show: its listing, twelve
 *  episodes and the recap 12.5, and the server row read for the recap.
 *  `[{ key, body }]`, as catalogueRows. */
function hianimeMemoryRows(kitsu) {
  return [MEMORY.listing, MEMORY.rows].map(({ key, body }) => ({
    key: key.replace("{kitsu}", kitsu),
    body,
  }));
}

/** Writes hianimeMemoryRows(kitsu) into the cache under the profile's
 *  `XDG_CACHE_HOME` (`cacheHome`), fresh as of now. */
function seedHianimeMemory(cacheHome, kitsu) {
  const db = metadataDb(cacheHome);
  for (const { key, body } of hianimeMemoryRows(kitsu)) seedReplay(db, key, body);
}

module.exports = { catalogueRows, seedCatalogue, hianimeMemoryRows, seedHianimeMemory };
