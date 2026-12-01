import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFilters, buildRooms, cleanDraft, keywordScore, packageEmbeddingText, rankHybrid, sanitizeFilters, tokenize, type SummaryItem,
} from "../src/lib/package-ai.js";
import { aiJson, cosine, embed, isUnsafe, parseJsonLoose } from "../src/lib/cf-ai.js";
import type { Env } from "../src/types.js";

function item(over: Partial<SummaryItem> = {}): SummaryItem {
  return {
    id: "p1", slug: "maldives-honeymoon", type: "FLEXIBLE", category: "HONEYMOON", title: "Maldives Honeymoon", subtitle: "Overwater villa",
    destinations: ["Maldives"], countryCodes: ["MV"], departureCity: "Dubai", nights: 4, days: 5, heroImage: null,
    highlights: ["Snorkelling", "Beach dinner"], featured: false, fromPrice: 6000, currency: "AED", priceBasis: "per person, twin sharing",
    rating: null, nextDeparture: null, ...over,
  } as SummaryItem;
}

test("embedding text covers the searchable fields and translations", () => {
  const text = packageEmbeddingText({
    title: "Baku & Gabala", subtitle: "Mountains and old town", category: "FAMILY", destinations: ["Baku", "Gabala"], countryCodes: ["AZ"],
    nights: 5, days: 6, departureCity: "Dubai", overview: "A family trip.", highlights: ["Cable car"], inclusions: ["Hotels", "Breakfast"],
    translations: { ar: { title: "باكو وقبالا" } }, type: "FIXED_DEPARTURE",
  }, ["Arrival in Baku", "Gabala day trip"]);
  for (const part of ["Baku & Gabala", "family holiday package", "Destinations: Baku, Gabala", "5 nights / 6 days from Dubai", "Cable car", "Gabala day trip", "Includes: Hotels", "باكو وقبالا", "fixed group departures"]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(text.length <= 6000);
});

test("query filters are validated, not trusted", () => {
  const f = sanitizeFilters({ budget: "5000", month: "2027-03", nights: 400, destination: "anywhere", category: "beach holiday", adults: 2, children: "1", keywords: ["Beach", "", 42] },
    { categories: ["HONEYMOON", "BEACH_HOLIDAY"], today: "2026-12-01" });
  assert.deepEqual(f, { budget: 5000, budgetIsTotal: false, month: "2027-03", category: "BEACH_HOLIDAY", adults: 2, children: 1, keywords: ["beach"] });
  assert.deepEqual(sanitizeFilters({ month: "2020-01", budget: -5 }, { today: "2026-12-01" }), {});
  assert.deepEqual(sanitizeFilters({ month: "2030-01" }, { today: "2026-12-01" }), {});   // more than 2 years ahead
  assert.deepEqual(sanitizeFilters(null), {});
});

test("hybrid ranking blends vector and keyword scores", () => {
  const terms = tokenize("quiet beach honeymoon please");
  assert.deepEqual(terms, ["quiet", "beach", "honeymoon"]);
  const a = item();
  const b = item({ id: "p2", slug: "baku", title: "Baku City Break", category: "FAMILY", destinations: ["Baku"], highlights: ["Old town"] });
  assert.equal(keywordScore(a, terms).matched.join(","), "beach,honeymoon");
  const ranked = rankHybrid([{ item: b, embedding: [0, 1] }, { item: a, embedding: [1, 0.1] }], [1, 0], terms);
  assert.equal(ranked[0].item.slug, "maldives-honeymoon");
  assert.ok(ranked[0].score > ranked[1].score);
  // No query vector: keyword only.
  const kw = rankHybrid([{ item: b, embedding: null }, { item: a, embedding: null }], null, terms);
  assert.equal(kw[0].item.slug, "maldives-honeymoon");
  assert.equal(kw[1].score, 0);
});

test("filters: budget per person, nights window, destination, category", () => {
  const items = [item(), item({ id: "p2", slug: "x", fromPrice: 9000 }), item({ id: "p3", slug: "y", nights: 9 }), item({ id: "p4", slug: "z", destinations: ["Bali"], title: "Bali" })];
  assert.deepEqual(applyFilters(items, { budget: 6500 }).map((i) => i.slug), ["maldives-honeymoon", "y", "z"]);
  assert.deepEqual(applyFilters(items, { budget: 13000, budgetIsTotal: true, adults: 2 }).map((i) => i.slug), ["maldives-honeymoon", "y", "z"]);
  assert.deepEqual(applyFilters(items, { nights: 5, destination: "maldives" }).map((i) => i.slug), ["maldives-honeymoon", "x"]);
  assert.equal(applyFilters(items, { category: "FAMILY" }).length, 0);
});

test("rooms for families follow the room rules", () => {
  const beds = (r: ReturnType<typeof buildRooms>[number]) => r.adults + r.childrenWithBed;
  const need = { SINGLE: 1, TWIN: 2, TRIPLE: 3 } as const;
  for (const [a, k] of [[1, 0], [1, 1], [2, 0], [2, 1], [2, 2], [3, 0], [4, 2], [5, 3], [1, 3]]) {
    const rooms = buildRooms(a, k);
    assert.equal(rooms.reduce((s, r) => s + r.adults, 0), a, `adults ${a}/${k}`);
    assert.equal(rooms.reduce((s, r) => s + r.childrenWithBed + r.childrenNoBed, 0), k, `children ${a}/${k}`);
    for (const r of rooms) { assert.equal(beds(r), need[r.roomType], `beds ${a}/${k}`); assert.ok(r.childrenNoBed <= 2); }
  }
  assert.deepEqual(buildRooms(1, 0), [{ roomType: "SINGLE", adults: 1, childrenWithBed: 0, childrenNoBed: 0, infants: 0 }]);
  assert.deepEqual(buildRooms(3, 0).map((r) => r.roomType), ["TRIPLE"]);
  assert.deepEqual(buildRooms(2, 1).map((r) => r.roomType), ["TRIPLE"]);
});

test("brochure drafts are cleaned into safe shapes", () => {
  const d = cleanDraft({
    title: "  Georgia   Highlights ", category: "adventure", countryCodes: ["ge", "Georgia"], nights: "6",
    highlights: ["Kazbegi", null, ""], cancellationPolicy: [{ daysBefore: 30, refundPercent: 90 }, { daysBefore: "x", refundPercent: 10 }],
    itinerary: [{ title: "Arrive Tbilisi", meals: ["breakfast", "Dinner", "x"], hotelStars: 9 }, {}],
    seoTitle: "x".repeat(100),
  });
  assert.equal(d.title, "Georgia Highlights");
  assert.equal(d.category, "ADVENTURE");
  assert.deepEqual(d.countryCodes, ["GE"]);
  assert.equal(d.nights, 6);
  assert.equal(d.days, 2);                      // from the itinerary length when missing
  assert.deepEqual(d.highlights, ["Kazbegi"]);
  assert.deepEqual(d.cancellationPolicy, [{ daysBefore: 30, refundPercent: 90 }]);
  assert.deepEqual(d.itinerary[0].meals, ["B", "D"]);
  assert.equal(d.itinerary[0].hotelStars, null);
  assert.equal(d.itinerary[1].title, "Day 2");
  assert.equal(d.seoTitle.length, 60);
  assert.equal(cleanDraft("nonsense").category, "HOLIDAY");
});

test("cf-ai helpers fail soft and parse model output", async () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Sure! {"a": [1,2]} hope that helps'), { a: [1, 2] });
  assert.equal(parseJsonLoose("no json"), null);
  assert.equal(cosine([1, 0], [1, 0]), 1);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.equal(cosine([1], [1, 2]), 0);

  const calls: { model: string; opts: unknown }[] = [];
  const env = {
    AI_GATEWAY_ID: "gw",
    AI: { async run(model: string, input: Record<string, unknown>, opts: unknown) {
      calls.push({ model, opts });
      if (model.includes("bge")) return { data: (input.text as string[]).map(() => [0.1, 0.2]) };
      if (model.includes("guard")) return { response: { safe: false, categories: ["S1"] } };
      return { response: '{"ok": true}' };
    } },
  } as unknown as Env;
  assert.deepEqual(await embed(env, ["a", " ", "b"]), [[0.1, 0.2], [0.1, 0.2]]);
  assert.equal(await isUnsafe(env, "bad"), true);
  assert.deepEqual(await aiJson(env, [{ role: "user", content: "hi" }]), { ok: true });
  assert.deepEqual((calls[0].opts as { gateway: { id: string } }).gateway.id, "gw");

  const broken = { AI: { async run() { throw new Error("down"); } } } as unknown as Env;
  assert.deepEqual(await embed(broken, ["a"]), []);
  assert.equal(await isUnsafe(broken, "x"), false);
  assert.equal(await aiJson(broken, [{ role: "user", content: "x" }]), null);
  assert.deepEqual(await embed({} as Env, ["a"]), []);
});
