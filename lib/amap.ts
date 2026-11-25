/**
 * Official Amap URI links. Embedded maps do not need a developer key.
 * https://developer.amap.com/api/uri-api/guide/embedded-map/summarize
 * https://developer.amap.com/api/uri-api/guide/embedded-map/search-result
 * https://developer.amap.com/api/uri-api/guide/search/search
 * https://developer.amap.com/api/uri-api/guide/travel/route
 * All locations passed to these URL builders must use GCJ-02 coordinates.
 */
export type MapLocation = {
  name: string;
  city: string;
  lng: number;
  lat: number;
  source: "preset" | "geolocation" | "manual";
};

export type Destination = { name: string; lng: number; lat: number };
export type TravelMode = "walk" | "car" | "bus" | "ride";
export type ShoppingSuggestion = { keyword: string; title: string; description: string };

/** Area reference centres, not a user's detected location or a list of merchants. */
export const PRESET_LOCATIONS: MapLocation[] = [
  { name: "深圳福田市民中心", city: "深圳", lng: 114.057868, lat: 22.543099, source: "preset" },
  { name: "深圳南山科技园", city: "深圳", lng: 113.951632, lat: 22.542739, source: "preset" },
  { name: "杭州西湖湖滨", city: "杭州", lng: 120.162243, lat: 30.250759, source: "preset" },
  { name: "杭州武林广场", city: "杭州", lng: 120.164791, lat: 30.274412, source: "preset" },
  { name: "上海人民广场", city: "上海", lng: 121.475245, lat: 31.232979, source: "preset" },
  { name: "北京国贸", city: "北京", lng: 116.461667, lat: 39.90925, source: "preset" },
  { name: "广州天河体育中心", city: "广州", lng: 113.325489, lat: 23.136828, source: "preset" },
  { name: "成都天府广场", city: "成都", lng: 104.066301, lat: 30.657204, source: "preset" },
  { name: "武汉江汉路", city: "武汉", lng: 114.29211, lat: 30.583114, source: "preset" },
];

export function validCoordinate(lng: number, lat: number): boolean {
  return Number.isFinite(lng) && Number.isFinite(lat)
    && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90;
}

function coordinates(point: { lng: number; lat: number }): string {
  if (!validCoordinate(point.lng, point.lat)) throw new RangeError("经纬度不在有效范围内。");
  return `${point.lng.toFixed(6)},${point.lat.toFixed(6)}`;
}

function pointWithName(point: Destination): string {
  // Commas delimit the three URI point fields; normalise commas inside labels.
  return `${coordinates(point)},${point.name.trim().replace(/,/g, "，")}`;
}

function travelMode(mode: TravelMode): TravelMode {
  if (!["walk", "car", "bus", "ride"].includes(mode)) throw new RangeError("不支持该出行方式。");
  return mode;
}

function mapUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  url.search = new URLSearchParams(params).toString();
  return url.toString();
}

/** Embedded search is supported on desktop and mobile with platform=pc. */
export function getEmbedUrl(location: MapLocation, keyword = "超市", radius = 3000): string {
  coordinates(location);
  if (!Number.isFinite(radius) || radius < 0) throw new RangeError("搜索半径必须是非负数。");
  return mapUrl("https://www.amap.com/ssr/embed/search", {
    keyword: keyword.trim() || "超市",
    lng: location.lng.toFixed(6),
    lat: location.lat.toFixed(6),
    radius: String(Math.min(50000, Math.round(radius))),
    name: location.name,
    city: location.city,
    platform: "pc",
    src: "shike-amap",
  });
}

/** Amap's centre parameter applies on mobile; city is also supplied for desktop. */
export function getSearchUrl(location: MapLocation, keyword = "超市"): string {
  return mapUrl("https://uri.amap.com/search", {
    keyword: keyword.trim() || "超市",
    center: coordinates(location),
    city: location.city,
    view: "map",
    src: "shike-amap",
    callnative: "1",
  });
}

export function getNavigationUrl(
  location: MapLocation,
  destination: Destination,
  mode: TravelMode = "walk",
): string {
  return mapUrl("https://uri.amap.com/navigation", {
    from: pointWithName(location),
    to: pointWithName(destination),
    mode: travelMode(mode),
    src: "shike-amap",
    callnative: "1",
  });
}

/** The embedded route API calls this parameter `type`, not URI navigation's `mode`. */
export function getRouteEmbedUrl(
  location: MapLocation,
  destination: Destination,
  mode: TravelMode = "walk",
): string {
  return mapUrl("https://www.amap.com/ssr/embed/dir", {
    from: pointWithName(location),
    to: pointWithName(destination),
    type: travelMode(mode),
    platform: "pc",
    src: "shike-amap",
  });
}

/**
 * Coarse regional mask from Natural Earth 1:110m, public domain.
 * Prevents the usual rectangular GCJ guard from shifting Malaysia, Japan, etc.
 * This approximation is not a boundary map; near coasts/borders prefer Amap's
 * official coordinate conversion service. Source:
 * https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_110m_admin_0_countries.geojson
 * https://www.naturalearthdata.com/about/terms-of-use/
 */
const GCJ02_REGION_RINGS: [number, number][][] = [
  [
    [109.47521,18.197701], [108.655208,18.507682], [108.626217,19.367888], [109.119056,19.821039], [110.211599,20.101254],
    [110.786551,20.077534], [111.010051,19.69593], [110.570647,19.255879], [110.339188,18.678395], [109.47521,18.197701],
  ],
  [
    [80.25999,42.349999], [80.18015,42.920068], [80.866206,43.180362], [79.966106,44.917517], [81.947071,45.317027],
    [82.458926,45.53965], [83.180484,47.330031], [85.16429,47.000956], [85.720484,47.452969], [85.768233,48.455751],
    [86.598776,48.549182], [87.35997,49.214981], [87.751264,49.297198], [88.013832,48.599463], [88.854298,48.069082],
    [90.280826,47.693549], [90.970809,46.888146], [90.585768,45.719716], [90.94554,45.286073], [92.133891,45.115076],
    [93.480734,44.975472], [94.688929,44.352332], [95.306875,44.241331], [95.762455,43.319449], [96.349396,42.725635],
    [97.451757,42.74889], [99.515817,42.524691], [100.845866,42.663804], [101.83304,42.514873], [103.312278,41.907468],
    [104.522282,41.908347], [104.964994,41.59741], [106.129316,42.134328], [107.744773,42.481516], [109.243596,42.519446],
    [110.412103,42.871234], [111.129682,43.406834], [111.829588,43.743118], [111.667737,44.073176], [111.348377,44.457442],
    [111.873306,45.102079], [112.436062,45.011646], [113.463907,44.808893], [114.460332,45.339817], [115.985096,45.727235],
    [116.717868,46.388202], [117.421701,46.672733], [118.874326,46.805412], [119.66327,46.69268], [119.772824,47.048059],
    [118.866574,47.74706], [118.064143,48.06673], [117.295507,47.697709], [116.308953,47.85341], [115.742837,47.726545],
    [115.485282,48.135383], [116.191802,49.134598], [116.678801,49.888531], [117.879244,49.510983], [119.288461,50.142883],
    [119.27939,50.58292], [120.18208,51.64355], [120.7382,51.96411], [120.725789,52.516226], [120.177089,52.753886],
    [121.003085,53.251401], [122.245748,53.431726], [123.57147,53.4588], [125.068211,53.161045], [125.946349,52.792799],
    [126.564399,51.784255], [126.939157,51.353894], [127.287456,50.739797], [127.6574,49.76027], [129.397818,49.4406],
    [130.582293,48.729687], [130.98726,47.79013], [132.50669,47.78896], [133.373596,48.183442], [135.026311,48.47823],
    [134.50081,47.57845], [134.11235,47.21248], [133.769644,46.116927], [133.09712,45.14409], [131.883454,45.321162],
    [131.02519,44.96796], [131.288555,44.11152], [131.144688,42.92999], [130.633866,42.903015], [130.64,42.395024],
    [129.994267,42.985387], [129.596669,42.424982], [128.052215,41.994285], [128.208433,41.466772], [127.343783,41.503152],
    [126.869083,41.816569], [126.182045,41.107336], [125.079942,40.569824], [124.265625,39.928493], [122.86757,39.637788],
    [122.131388,39.170452], [121.054554,38.897471], [121.585995,39.360854], [121.376757,39.750261], [122.168595,40.422443],
    [121.640359,40.94639], [120.768629,40.593388], [119.639602,39.898056], [119.023464,39.252333], [118.042749,39.204274],
    [117.532702,38.737636], [118.059699,38.061476], [118.87815,37.897325], [118.911636,37.448464], [119.702802,37.156389],
    [120.823457,37.870428], [121.711259,37.481123], [122.357937,37.454484], [122.519995,36.930614], [121.104164,36.651329],
    [120.637009,36.11144], [119.664562,35.609791], [119.151208,34.909859], [120.227525,34.360332], [120.620369,33.376723],
    [121.229014,32.460319], [121.908146,31.692174], [121.891919,30.949352], [121.264257,30.676267], [121.503519,30.142915],
    [122.092114,29.83252], [121.938428,29.018022], [121.684439,28.225513], [121.125661,28.135673], [120.395473,27.053207],
    [119.585497,25.740781], [118.656871,24.547391], [117.281606,23.624501], [115.890735,22.782873], [114.763827,22.668074],
    [114.152547,22.22376], [113.80678,22.54834], [113.241078,22.051367], [111.843592,21.550494], [110.785466,21.397144],
    [110.444039,20.341033], [109.889861,20.282457], [109.627655,21.008227], [109.864488,21.395051], [108.522813,21.715212],
    [108.05018,21.55238], [107.04342,21.811899], [106.567273,22.218205], [106.725403,22.794268], [105.811247,22.976892],
    [105.329209,23.352063], [104.476858,22.81915], [103.504515,22.703757], [102.706992,22.708795], [102.170436,22.464753],
    [101.652018,22.318199], [101.80312,21.174367], [101.270026,21.201652], [101.180005,21.436573], [101.150033,21.849984],
    [100.416538,21.558839], [99.983489,21.742937], [99.240899,22.118314], [99.531992,22.949039], [98.898749,23.142722],
    [98.660262,24.063286], [97.60472,23.897405], [97.724609,25.083637], [98.671838,25.918703], [98.712094,26.743536],
    [98.68269,27.508812], [98.246231,27.747221], [97.911988,28.335945], [97.327114,28.261583], [96.248833,28.411031],
    [96.586591,28.83098], [96.117679,29.452802], [95.404802,29.031717], [94.56599,29.277438], [93.413348,28.640629],
    [92.503119,27.896876], [91.696657,27.771742], [91.258854,28.040614], [90.730514,28.064954], [90.015829,28.296439],
    [89.47581,28.042759], [88.814248,27.299316], [88.730326,28.086865], [88.120441,27.876542], [86.954517,27.974262],
    [85.82332,28.203576], [85.011638,28.642774], [84.23458,28.839894], [83.898993,29.320226], [83.337115,29.463732],
    [82.327513,30.115268], [81.525804,30.422717], [81.111256,30.183481], [79.721367,30.882715], [78.738894,31.515906],
    [78.458446,32.618164], [79.176129,32.48378], [79.208892,32.994395], [78.811086,33.506198], [78.912269,34.321936],
    [77.837451,35.49401], [76.192848,35.898403], [75.896897,36.666806], [75.158028,37.133031], [74.980002,37.41999],
    [74.829986,37.990007], [74.864816,38.378846], [74.257514,38.606507], [73.928852,38.505815], [73.675379,39.431237],
    [73.960013,39.660008], [73.822244,39.893973], [74.776862,40.366425], [75.467828,40.562072], [76.526368,40.427946],
    [76.904484,41.066486], [78.187197,41.185316], [78.543661,41.582243], [80.11943,42.123941], [80.25999,42.349999],
  ],
];

function withinGcjRegion(lng: number, lat: number): boolean {
  return GCJ02_REGION_RINGS.some((ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  });
}

/**
 * Conventional WGS84 → GCJ-02 approximation for browser GPS coordinates.
 * Returns [longitude, latitude], leaving coordinates outside the applicable
 * regional mask unchanged. Never call this on an Amap API result.
 * Where a Web Service key is available, Amap also provides its official converter:
 * https://developer.amap.com/api/webservice/guide/api/convert
 */
export function wgs84ToGcj02(lng: number, lat: number): [number, number] {
  if (!validCoordinate(lng, lat)) throw new RangeError("经纬度不在有效范围内。");
  if (!withinGcjRegion(lng, lat)) return [lng, lat];

  const x = lng - 105;
  const y = lat - 35;
  const wave = (value: number) => Math.sin(value * Math.PI);
  const common = (20 * wave(6 * x) + 20 * wave(2 * x)) * 2 / 3;
  const rawLat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
    + common + (20 * wave(y) + 40 * wave(y / 3)) * 2 / 3
    + (160 * wave(y / 12) + 320 * wave(y / 30)) * 2 / 3;
  const rawLng = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
    + common + (20 * wave(x) + 40 * wave(x / 3)) * 2 / 3
    + (150 * wave(x / 12) + 300 * wave(x / 30)) * 2 / 3;
  const axis = 6378245;
  const eccentricity = 0.006693421622965943;
  const radLat = lat * Math.PI / 180;
  const magic = 1 - eccentricity * Math.sin(radLat) ** 2;
  const root = Math.sqrt(magic);
  const deltaLat = rawLat * 180 / ((axis * (1 - eccentricity)) / (magic * root) * Math.PI);
  const deltaLng = rawLng * 180 / (axis / root * Math.cos(radLat) * Math.PI);
  return [lng + deltaLng, lat + deltaLat];
}

/** Suggestions are store categories to look for, never inventory/coverage claims. */
export function shoppingSuggestions(items: { name: string; category: string }[]): ShoppingSuggestion[] {
  const suggestions: ShoppingSuggestion[] = [
    { keyword: "超市", title: "综合超市", description: "把蔬菜、肉蛋与主食放在同一次采购中。" },
    { keyword: "菜市场", title: "附近菜市场", description: "寻找蔬菜、鲜肉与日常食材的采购地点。" },
    { keyword: "盒马鲜生", title: "盒马门店", description: "查看附近盒马门店，具体商品以门店为准。" },
    { keyword: "生鲜超市", title: "生鲜超市", description: "看看周边的生鲜采购选择。" },
  ];
  const terms = items.map((item) => `${item.name} ${item.category}`).join(" ");
  if (/海鲜|水产|虾|蟹|蛤|牡蛎|生蚝|鱼|贝类|鱿/.test(terms)) {
    suggestions.push({ keyword: "海鲜市场", title: "海鲜与水产", description: "清单中有水产食材，可进一步查看附近海鲜市场。" });
  }
  if (/烘焙|面粉|酵母|奶油|黄油|可可粉|泡打粉/.test(terms)) {
    suggestions.push({ keyword: "烘焙原料", title: "烘焙原料店", description: "清单中有烘焙食材，可查看专门的原料店。" });
  }
  return suggestions;
}
