// The catalogue's rows an e2e spec seeds for a play with the video
// sources switched on: what e2e-catalogue.cjs writes for a show is the
// fixture's sample, which the backend's tests hold to what it reads
// (backend/src/foundation/e2e_rows_test.rs).

const test = require("node:test");
const assert = require("node:assert/strict");

const { catalogueRows } = require("./e2e-catalogue.cjs");
const ROWS = require("../e2e/fixtures/catalogue-rows.json");

test("the rows written for the sample's show are the fixture's sample", () => {
  assert.deepEqual(catalogueRows(ROWS.sample.show), ROWS.sample.rows);
});

test("every row is keyed by the show's own ids", () => {
  const rows = catalogueRows({ kitsu: "77", mal: 12, anilist: 34 });
  assert.deepEqual(
    rows.map((r) => r.key),
    ["kitsu:external-ids:v3:k77", "foundation:entry:v1:77", "foundation:filing:v1:77:m12"],
  );
  assert.equal(rows[1].body.id, "77");
  assert.deepEqual(rows[0].body, { mal: 12, anilist: 34, cover: false });
});

test("a spec's entry fields stand over the fixture's", () => {
  const [, entry] = catalogueRows({ kitsu: "77", mal: 12, anilist: 34, entry: { episode_count: 2 } });
  assert.equal(entry.body.episode_count, 2);
  assert.equal(entry.body.status, ROWS.entry.body.status);
});
