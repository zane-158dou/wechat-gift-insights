import { ApiError, errorResponse, fetchJson, jsonResponse, publicHttpsBase, readJson, runtimeSecret, stringField } from "@/lib/server-helpers";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const deadline = Date.now() + 60_000;
    const body = await readJson(request);
    const [configuredBase, configuredToken] = await Promise.all([runtimeSecret("MEALIE_BASE_URL"), runtimeSecret("MEALIE_API_TOKEN")]);
    const suppliedBase = stringField(body.baseUrl, 500);
    const base = publicHttpsBase(suppliedBase || configuredBase);
    const configuredMatches = configuredBase && publicHttpsBase(configuredBase) === base;
    // An arbitrary user-supplied host must never receive a server-owned token.
    const token = stringField(body.token, 4096) || (configuredMatches ? configuredToken : "");
    if (!token) throw new ApiError("请填写该 Mealie 实例的 API Token。", 400, "MEALIE_TOKEN_REQUIRED");
    const headers = { Authorization: `Bearer ${token}` };
    const list = await fetchJson(`${base}/api/recipes?perPage=40&page=1`, { headers }, "Mealie", 20_000, 3 * 1024 * 1024);
    const items = Array.isArray(list.items) ? list.items : Array.isArray(list.data) ? list.data : Array.isArray(list.recipes) ? list.recipes : [];
    if (!items.length) return jsonResponse({ recipes: [], imported: 0, message: "该 Mealie 实例还没有可访问的食谱。" });
    const candidates = items.slice(0, 20).filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)));
    const recipes: Record<string, unknown>[] = [];
    let unavailable = 0;
    for (let start = 0; start < candidates.length; start += 5) {
      if (Date.now() >= deadline) { unavailable += candidates.length - start; break; }
      const batch = await Promise.allSettled(candidates.slice(start, start + 5).map(async (item) => {
        if (Array.isArray(item.recipeIngredient) && item.recipeIngredient.length) return item;
        const slug = typeof item.slug === "string" ? item.slug : typeof item.id === "string" ? item.id : "";
        if (!slug || slug.length > 250) throw new ApiError("Mealie 食谱缺少有效标识。", 502);
        return fetchJson(`${base}/api/recipes/${encodeURIComponent(slug)}`, { headers }, "Mealie", Math.max(1, Math.min(15_000, deadline - Date.now())), 300 * 1024);
      }));
      for (const result of batch) {
        if (result.status === "fulfilled") recipes.push(result.value);
        else unavailable += 1;
      }
    }
    if (!recipes.length) throw new ApiError("已连接 Mealie，但无法读取食谱详情。请检查 Token 的访问权限。", 502, "MEALIE_RECIPES_UNAVAILABLE");
    return jsonResponse({ recipes, imported: recipes.length, limitedTo: 20, unavailable, message: unavailable ? `读取了 ${recipes.length} 份食谱，另有 ${unavailable} 份暂时无法读取。` : `读取了 ${recipes.length} 份食谱。每次最多导入前 20 份。` });
  } catch (error) { return errorResponse(error); }
}
