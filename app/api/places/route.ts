import { ApiError, errorResponse, fetchJson, jsonResponse, numericField, providerText, readJson, runtimeSecret, stringField } from "@/lib/server-helpers";

export const dynamic = "force-dynamic";

const AMAP_ERRORS: Record<string, string> = {
  "10001": "高德 Key 无效，请检查 Web 服务 Key。",
  "10002": "该高德 Key 尚未开通此服务。",
  "10003": "今日高德查询额度已用完，可继续在地图中查看。",
  "10004": "高德查询过于频繁，请稍后再试。",
  "10005": "高德 Key 的服务器 IP 白名单不匹配。",
  "10006": "高德 Key 的域名配置不匹配。",
  "10007": "高德 Key 的签名配置不匹配。",
  "10009": "高德 Key 的服务平台类型不匹配，请使用 Web 服务 Key。",
  "10044": "该高德账号暂未开通所需服务。",
};

function coordinates(value: unknown): { lng: number; lat: number } | null {
  const parts = providerText(value).split(",");
  if (parts.length !== 2) return null;
  const lng = Number(parts[0]);
  const lat = Number(parts[1]);
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? { lng, lat } : null;
}

async function amapRequest(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const url = new URL(path, "https://restapi.amap.com");
  url.search = new URLSearchParams({ ...params, output: "JSON" }).toString();
  const data = await fetchJson(url, {}, "高德地图", 18_000);
  if (data.status !== "1") {
    const code = providerText(data.infocode);
    throw new ApiError(AMAP_ERRORS[code] ?? `高德暂时无法完成查询（${/^\d+$/.test(code) ? code : "未知错误"}）。`, 502, "AMAP_QUERY_FAILED");
  }
  return data;
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const key = stringField(body.key, 256) || await runtimeSecret("AMAP_WEB_KEY");
    if (!key) throw new ApiError("填写高德 Web 服务 Key 后即可查询门店列表；嵌入地图和高德跳转仍可直接使用。", 400, "AMAP_KEY_REQUIRED");
    const action = stringField(body.action, 20) || "search";
    if (action === "geocode") {
      const address = stringField(body.address, 200);
      const city = stringField(body.city, 60);
      if (!address) throw new ApiError("请输入需要定位的地址。");
      const data = await amapRequest("/v3/geocode/geo", { key, address, ...(city ? { city } : {}) });
      const geocodes = Array.isArray(data.geocodes) ? data.geocodes : [];
      const locations = geocodes.slice(0, 10).flatMap((value) => {
        if (!value || typeof value !== "object") return [];
        const item = value as Record<string, unknown>;
        const point = coordinates(item.location);
        const province = providerText(item.province);
        const cityName = providerText(item.city) || (/^(北京|上海|天津|重庆)市?$/.test(province) ? province : "");
        return point ? [{ name: providerText(item.formatted_address) || address, ...point, level: providerText(item.level), city: cityName }] : [];
      });
      return jsonResponse({ locations, source: "amap" });
    }
    const lng = numericField(body.lng, -180, 180);
    const lat = numericField(body.lat, -90, 90);
    const location = `${lng.toFixed(6)},${lat.toFixed(6)}`;
    if (action === "convert") {
      const data = await amapRequest("/v3/assistant/coordinate/convert", { key, locations: location, coordsys: "gps" });
      const converted = coordinates(data.locations);
      if (!converted) throw new ApiError("高德没有返回有效的转换坐标。", 502, "AMAP_INVALID_COORDINATES");
      return jsonResponse({ ...converted, source: "amap" });
    }
    if (action !== "search") throw new ApiError("不支持的地图操作。");
    const keywords = stringField(body.keywords, 60) || "超市";
    const radius = Math.round(numericField(body.radius, 100, 50_000, 3000));
    const data = await amapRequest("/v3/place/around", { key, location, keywords, radius: String(radius), sortrule: "distance", offset: "20", page: "1", extensions: "all" });
    const pois = Array.isArray(data.pois) ? data.pois : [];
    const places = pois.slice(0, 20).flatMap((value) => {
      if (!value || typeof value !== "object") return [];
      const item = value as Record<string, unknown>;
      const point = coordinates(item.location);
      const name = providerText(item.name);
      if (!point || !name) return [];
      const distanceText = providerText(item.distance);
      const distance = distanceText ? Number(distanceText) : NaN;
      return [{
        id: providerText(item.id) || `${point.lng},${point.lat}`,
        name,
        address: providerText(item.address) || [item.pname, item.cityname, item.adname].map(providerText).filter(Boolean).join(""),
        ...point,
        distance: Number.isFinite(distance) && distance >= 0 ? distance : null,
        type: providerText(item.type),
        phone: providerText(item.tel),
      }];
    });
    return jsonResponse({ places, source: "amap", distanceKind: "nearby", message: "门店信息来自高德；距离为周边搜索距离，不代表步行距离。商品库存与价格需到店确认。" });
  } catch (error) { return errorResponse(error); }
}
