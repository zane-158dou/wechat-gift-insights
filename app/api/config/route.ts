import { jsonResponse, runtimeSecret } from "@/lib/server-helpers";

export const dynamic = "force-dynamic";

export async function GET() {
  const [deepseek, qwen, amap, mealieUrl, mealieToken] = await Promise.all([
    runtimeSecret("DEEPSEEK_API_KEY"),
    runtimeSecret("DASHSCOPE_API_KEY"),
    runtimeSecret("AMAP_WEB_KEY"),
    runtimeSecret("MEALIE_BASE_URL"),
    runtimeSecret("MEALIE_API_TOKEN"),
  ]);
  return jsonResponse({ deepseek: Boolean(deepseek), qwen: Boolean(qwen), amap: Boolean(amap), mealie: Boolean(mealieUrl && mealieToken) });
}
