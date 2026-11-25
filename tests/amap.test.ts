import assert from "node:assert/strict";
import test from "node:test";

// URL-based import lets Node's native TypeScript loader resolve the source
// without requiring a bundler-specific .ts import compiler option.
const {
  PRESET_LOCATIONS, validCoordinate, getEmbedUrl, getSearchUrl,
  getNavigationUrl, getRouteEmbedUrl, wgs84ToGcj02, shoppingSuggestions,
} = await import(new URL("../lib/amap.ts", import.meta.url).href);

const origin = { name: "福田 市民中心", city: "深圳", lng: 114.057868, lat: 22.543099, source: "preset" };
const destination = { name: "蔬菜 & 鲜肉,门店", lng: 114.061234, lat: 22.546789 };

test("coordinate validation rejects non-finite values and impossible ranges", () => {
  for (const point of [[0, 0], [180, 90], [-180, -90], [114.05, 22.54]]) {
    assert.equal(validCoordinate(...point), true);
  }
  for (const point of [[181, 0], [0, -91], [NaN, 0], [0, Infinity], ["114", 22]]) {
    assert.equal(validCoordinate(...point), false);
  }
  assert.throws(() => getEmbedUrl({ ...origin, lat: NaN }, "超市", 3000), RangeError);
  assert.throws(() => wgs84ToGcj02(114, 100), RangeError);
});

test("presets are explicitly marked area references and include the requested cities", () => {
  assert.deepEqual(PRESET_LOCATIONS[0], {
    name: "深圳福田市民中心", city: "深圳", lng: 114.057868, lat: 22.543099, source: "preset",
  });
  for (const point of PRESET_LOCATIONS) {
    assert.equal(point.source, "preset");
    assert.equal(validCoordinate(point.lng, point.lat), true);
  }
  const cities = new Set(PRESET_LOCATIONS.map((point: { city: string }) => point.city));
  for (const city of ["深圳", "杭州", "上海", "北京", "广州", "成都", "武汉"]) assert.ok(cities.has(city));
});

test("embedded searches encode user text as data and retain mobile-compatible iframe parameters", () => {
  const url = new URL(getEmbedUrl(origin, "超市 & 菜市场?key=bad#标签", 3000));
  assert.equal(url.origin, "https://www.amap.com");
  assert.equal(url.pathname, "/ssr/embed/search");
  assert.equal(url.searchParams.get("keyword"), "超市 & 菜市场?key=bad#标签");
  assert.equal(url.searchParams.get("key"), null);
  assert.equal(url.hash, "");
  assert.equal(url.searchParams.get("lng"), "114.057868");
  assert.equal(url.searchParams.get("lat"), "22.543099");
  assert.equal(url.searchParams.get("radius"), "3000");
  assert.equal(url.searchParams.get("platform"), "pc");
  assert.equal(new URL(getEmbedUrl(origin, " ", 70000)).searchParams.get("radius"), "50000");
  assert.equal(new URL(getEmbedUrl(origin, " ", 3000)).searchParams.get("keyword"), "超市");
  assert.throws(() => getEmbedUrl(origin, "超市", -1), RangeError);
});

test("URI search includes both desktop city and mobile search centre", () => {
  const url = new URL(getSearchUrl(origin, "盒马鲜生"));
  assert.equal(url.origin, "https://uri.amap.com");
  assert.equal(url.pathname, "/search");
  assert.equal(url.searchParams.get("center"), "114.057868,22.543099");
  assert.equal(url.searchParams.get("city"), "深圳");
  assert.equal(url.searchParams.get("keyword"), "盒马鲜生");
  assert.equal(url.searchParams.get("callnative"), "1");
});

test("URI and embedded routes keep separate official mode parameter names", () => {
  for (const mode of ["walk", "car", "bus", "ride"]) {
    const link = new URL(getNavigationUrl(origin, destination, mode));
    const embedded = new URL(getRouteEmbedUrl(origin, destination, mode));
    assert.equal(link.pathname, "/navigation");
    assert.equal(link.searchParams.get("mode"), mode);
    assert.equal(link.searchParams.has("type"), false);
    assert.equal(embedded.pathname, "/ssr/embed/dir");
    assert.equal(embedded.searchParams.get("type"), mode);
    assert.equal(embedded.searchParams.has("mode"), false);
    assert.equal(embedded.searchParams.get("platform"), "pc");
    assert.equal(link.searchParams.get("to"), "114.061234,22.546789,蔬菜 & 鲜肉，门店");
    assert.equal(link.searchParams.get("from"), "114.057868,22.543099,福田 市民中心");
  }
});

test("GPS conversion matches known reference points and preserves overseas coordinates", () => {
  const beijing = wgs84ToGcj02(116.404, 39.915);
  assert.ok(Math.abs(beijing[0] - 116.410244499) < 0.000001);
  assert.ok(Math.abs(beijing[1] - 39.916404282) < 0.000001);
  const shanghai = wgs84ToGcj02(121.4737, 31.2304);
  assert.ok(Math.abs(shanghai[0] - 121.478223059) < 0.000001);
  assert.ok(Math.abs(shanghai[1] - 31.228457737) < 0.000001);
  assert.deepEqual(wgs84ToGcj02(101.6869, 3.139), [101.6869, 3.139]);
  assert.deepEqual(wgs84ToGcj02(-0.1276, 51.5072), [-0.1276, 51.5072]);
});

test("store suggestions add relevant specialist channels without changing the default channels", () => {
  const base = shoppingSuggestions([]);
  assert.deepEqual(base.map((item: { keyword: string }) => item.keyword), ["超市", "菜市场", "盒马鲜生", "生鲜超市"]);
  const seafood = shoppingSuggestions([{ name: "虾仁", category: "肉蛋水产" }]);
  assert.ok(seafood.some((item: { keyword: string }) => item.keyword === "海鲜市场"));
  assert.equal(seafood.some((item: { keyword: string }) => item.keyword === "烘焙原料"), false);
  const bakery = shoppingSuggestions([{ name: "高筋面粉", category: "主食" }, { name: "黄油", category: "乳品" }]);
  assert.ok(bakery.some((item: { keyword: string }) => item.keyword === "烘焙原料"));
  assert.equal(bakery.some((item: { keyword: string }) => item.keyword === "海鲜市场"), false);
  assert.equal(new Set(bakery.map((item: { keyword: string }) => item.keyword)).size, bakery.length);
});
