/**
 * 食刻的可审阅本地菜谱规划器。
 * 这里按显式筛选条件安排内置菜谱，不模拟 LLM，不提供门店价格或营养测量值。
 */
export type Ingredient = {
  name: string;
  quantity: number;
  unit: string;
  category: string;
};

export type Recipe = {
  id: string;
  title: string;
  description: string;
  servings: number;
  minutes: number;
  tags: string[];
  ingredients: Ingredient[];
  steps: string[];
  tone: string;
  emoji: string;
  source?: string;
  sourceUrl?: string;
};

export type Preferences = {
  people: number;
  days: number;
  meals: string[];
  diet: string;
  avoid: string[];
  maxMinutes: number;
  budget: number;
};

export type MealSlot = {
  id: string;
  /** 从 0 开始，第 0 天对应计划开始日。 */
  day: number;
  meal: string;
  recipe: Recipe;
};

export type ShoppingItem = Ingredient & { id: string; recipes: string[] };

const VEGETABLE = "蔬菜水果";
const PROTEIN = "肉蛋水产";
const GRAIN = "主食杂粮";
const DAIRY = "豆奶制品";
const SEASONING = "调味配料";
const CATEGORIES = [VEGETABLE, PROTEIN, GRAIN, DAIRY, SEASONING];
const ingredient = (name: string, quantity: number, unit = "g", category = VEGETABLE): Ingredient => ({ name, quantity, unit, category });
const oil = () => ingredient("食用油", 10, "ml", SEASONING);
const salt = () => ingredient("盐", 2, "g", SEASONING);
const soy = () => ingredient("生抽", 10, "ml", SEASONING);
const rice = (quantity = 150) => ingredient("大米", quantity, "g", GRAIN);

type RecipeInput = Omit<Recipe, "servings" | "source"> & { servings?: number };
const recipe = (item: RecipeInput): Recipe => ({ servings: 2, source: "食刻内置菜谱", ...item });

/** 原创家常做法，食材数量为给定份数的参考备料量，时间为备餐参考。 */
export const RECIPES: Recipe[] = [
  recipe({
    id: "tomato-egg-rice", title: "番茄鸡蛋盖饭", description: "酸甜番茄裹住嫩滑鸡蛋，配一碗热饭。", minutes: 25,
    tags: ["家常", "实惠"], tone: "tomato", emoji: "🍅",
    ingredients: [ingredient("番茄", 400), ingredient("鸡蛋", 3, "个", PROTEIN), rice(), ingredient("小葱", 10), oil(), salt()],
    steps: ["大米淘洗后按电饭煲刻度煮饭；番茄切块，鸡蛋打散。", "热锅加油，倒入蛋液炒至凝固，盛出。", "放番茄炒出汁，加少量水焖软。", "加入鸡蛋和盐翻匀，确认鸡蛋熟透后配米饭，撒葱花。"],
  }),
  recipe({
    id: "chicken-broccoli-rice", title: "香煎鸡胸西兰花饭", description: "鸡胸肉、西兰花和米饭，清爽又方便。", minutes: 30,
    tags: ["高蛋白", "家常"], tone: "green", emoji: "🥦",
    ingredients: [ingredient("鸡胸肉", 300, "g", PROTEIN), ingredient("西兰花", 300), rice(), ingredient("大蒜", 10), oil(), soy(), ingredient("黑胡椒", 1, "g", SEASONING)],
    steps: ["先煮米饭；鸡胸肉切成薄片，拌入生抽和黑胡椒。", "西兰花切小朵洗净，焯至熟透。", "热锅加油和蒜末，煎鸡胸肉至两面金黄且中心熟透。", "把米饭、鸡胸肉和西兰花装盘。"],
  }),
  recipe({
    id: "beef-pepper-noodles", title: "彩椒牛肉拌面", description: "脆甜彩椒配嫩牛肉，拌匀就能开饭。", minutes: 25,
    tags: ["高蛋白", "家常"], tone: "pepper", emoji: "🫑",
    ingredients: [ingredient("牛肉", 250, "g", PROTEIN), ingredient("彩椒", 250), ingredient("面条", 180, "g", GRAIN), ingredient("洋葱", 100), oil(), soy()],
    steps: ["牛肉切片用生抽拌匀，彩椒和洋葱切丝。", "面条按包装说明煮熟，沥水备用。", "热锅加油炒熟牛肉，放彩椒和洋葱炒至断生。", "加入面条与少量面汤拌匀，确认牛肉熟透后出锅。"],
  }),
  recipe({
    id: "mushroom-tofu-rice", title: "菌菇豆腐焖饭", description: "鲜香菌菇与豆腐，用一口锅轻松完成。", minutes: 30,
    tags: ["素食", "高蛋白", "实惠"], tone: "mushroom", emoji: "🍄",
    ingredients: [ingredient("北豆腐", 300, "g", DAIRY), ingredient("鲜香菇", 150), ingredient("胡萝卜", 100), rice(), ingredient("小葱", 10), oil(), soy()],
    steps: ["大米淘净，豆腐切块，香菇和胡萝卜切丁。", "锅内加油，轻煎豆腐后加入香菇、胡萝卜翻炒。", "倒入电饭煲，与大米和生抽拌匀，按刻度补水。", "煮饭程序结束后焖几分钟，确认米饭熟透再撒葱花。"],
  }),
  recipe({
    id: "shrimp-zucchini-noodles", title: "西葫芦虾仁面", description: "一碗鲜味清汤，蔬菜、虾仁和主食都有。", minutes: 15,
    tags: ["高蛋白", "快手"], tone: "shrimp", emoji: "🍤",
    ingredients: [ingredient("虾仁", 250, "g", PROTEIN), ingredient("西葫芦", 250), ingredient("面条", 160, "g", GRAIN), ingredient("姜", 10), oil(), salt()],
    steps: ["西葫芦切片，虾仁清洗，姜切丝。", "锅内加油煸香姜丝，加水煮沸。", "下入面条，按包装时间煮制，中途加入西葫芦和虾仁。", "确认虾仁全熟、面条熟透后加盐调味。"],
  }),
  recipe({
    id: "chickpea-tomato-pasta", title: "鹰嘴豆番茄意面", description: "用熟鹰嘴豆做一盘浓郁的植物风味意面。", minutes: 20,
    tags: ["素食", "高蛋白"], tone: "tomato", emoji: "🍝",
    ingredients: [ingredient("熟鹰嘴豆", 250, "g", DAIRY), ingredient("番茄", 300), ingredient("意大利面", 160, "g", GRAIN), ingredient("洋葱", 80), ingredient("大蒜", 10), oil(), salt()],
    steps: ["意大利面按包装说明煮熟，保留少量面汤。", "蒜末与洋葱炒香，加入番茄块煮软。", "加入沥干的熟鹰嘴豆和少量面汤煮开。", "放入意面拌匀，加盐调味后装盘。"],
  }),
  recipe({
    id: "pork-cabbage-rice", title: "卷心菜肉丝饭", description: "清甜卷心菜与肉丝同炒，经典下饭组合。", minutes: 25,
    tags: ["家常", "实惠", "高蛋白"], tone: "green", emoji: "🥬",
    ingredients: [ingredient("猪瘦肉", 250, "g", PROTEIN), ingredient("卷心菜", 350), rice(), ingredient("大蒜", 10), oil(), soy()],
    steps: ["大米先煮饭，猪瘦肉切丝，卷心菜洗净切丝。", "锅内加油和蒜末，炒肉丝至熟透。", "加入卷心菜翻炒，加生抽和少量水。", "卷心菜熟软后关火，与米饭一起盛盘。"],
  }),
  recipe({
    id: "pumpkin-lentil-stew", title: "南瓜红扁豆烩饭", description: "软糯南瓜和红扁豆，暖乎乎的一锅饭。", minutes: 35,
    tags: ["素食", "实惠"], tone: "pumpkin", emoji: "🎃",
    ingredients: [ingredient("南瓜", 350), ingredient("红扁豆", 100, "g", GRAIN), rice(120), ingredient("洋葱", 80), oil(), salt()],
    steps: ["南瓜去皮切丁，大米和红扁豆淘洗干净。", "锅里加油炒香洋葱，放入南瓜略炒。", "加入大米、红扁豆和足量水，煮开后转小火。", "煮至谷物和红扁豆完全熟软，按需补水，加盐拌匀。"],
  }),
  recipe({
    id: "salmon-spinach-rice", title: "煎三文鱼菠菜饭", description: "香煎鱼肉配菠菜，简单做一份完整晚餐。", minutes: 30,
    tags: ["高蛋白"], tone: "shrimp", emoji: "🐟",
    ingredients: [ingredient("三文鱼", 300, "g", PROTEIN), ingredient("菠菜", 300), rice(), ingredient("柠檬", 0.5, "个", VEGETABLE), oil(), salt()],
    steps: ["先煮米饭，鱼肉擦干，菠菜洗净。", "菠菜焯至熟透，沥干后放入餐盘。", "热锅加油，分面煎鱼至中心熟透，加少量盐。", "配米饭并按喜好挤少许柠檬汁。"],
  }),
  recipe({
    id: "potato-carrot-curry", title: "土豆胡萝卜咖喱饭", description: "柔和蔬菜咖喱，配米饭刚刚好。", minutes: 30,
    tags: ["素食", "实惠", "家常"], tone: "pumpkin", emoji: "🥔",
    ingredients: [ingredient("土豆", 300), ingredient("胡萝卜", 150), ingredient("洋葱", 100), rice(), ingredient("纯植物咖喱粉", 8, "g", SEASONING), oil(), salt()],
    steps: ["先煮米饭，土豆、胡萝卜和洋葱切小块。", "热锅加油炒洋葱，再加入土豆和胡萝卜。", "倒入咖喱粉和适量水，小火煮至蔬菜完全熟软。", "加盐调味，收至喜欢的浓度后配米饭。"],
  }),
  recipe({
    id: "tofu-spinach-noodles", title: "菠菜豆腐汤面", description: "清爽汤面加上豆腐，一餐不费力。", minutes: 15,
    tags: ["素食", "高蛋白", "快手", "实惠"], tone: "green", emoji: "🍜",
    ingredients: [ingredient("北豆腐", 300, "g", DAIRY), ingredient("菠菜", 250), ingredient("面条", 160, "g", GRAIN), ingredient("鲜香菇", 100), oil(), salt()],
    steps: ["菠菜洗净，豆腐切块，香菇切片。", "锅内加油煸香香菇，加水煮沸。", "加入面条和豆腐，按面条包装时间煮制。", "最后放菠菜煮熟，加盐即可。"],
  }),
  recipe({
    id: "chicken-corn-wrap", title: "鸡肉玉米全麦卷", description: "一张饼卷起蔬菜与鸡肉，带走也方便。", minutes: 15,
    tags: ["高蛋白", "快手"], tone: "corn", emoji: "🌯",
    ingredients: [ingredient("鸡胸肉", 250, "g", PROTEIN), ingredient("全麦卷饼", 4, "张", GRAIN), ingredient("熟玉米粒", 100), ingredient("生菜", 150), ingredient("番茄", 150), oil(), salt()],
    steps: ["鸡胸肉切薄片，生菜和番茄洗净备用。", "热锅加油，煎鸡肉至中心熟透，用盐调味。", "卷饼和熟玉米粒分别加热。", "卷饼铺生菜、番茄、玉米和鸡肉，卷紧即可。"],
  }),
  recipe({
    id: "egg-cucumber-soba", title: "鸡蛋黄瓜荞麦面", description: "清爽黄瓜配熟鸡蛋，忙碌时也能好好吃。", minutes: 15,
    tags: ["快手", "实惠", "高蛋白"], tone: "green", emoji: "🥒",
    ingredients: [ingredient("鸡蛋", 4, "个", PROTEIN), ingredient("黄瓜", 250), ingredient("荞麦面", 180, "g", GRAIN), ingredient("芝麻油", 5, "ml", SEASONING), soy()],
    steps: ["鸡蛋放入水中煮至蛋白蛋黄凝固，剥壳切块。", "荞麦面按包装说明煮熟，沥干。", "黄瓜洗净切丝，铺在面上。", "加入熟鸡蛋、生抽、芝麻油和少许凉开水拌匀。"],
  }),
  recipe({
    id: "blackbean-pepper-wrap", title: "黑豆彩椒杂蔬卷", description: "熟黑豆和彩色蔬菜，一卷清爽的植物餐。", minutes: 15,
    tags: ["素食", "高蛋白", "快手", "实惠"], tone: "pepper", emoji: "🫘",
    ingredients: [ingredient("熟黑豆", 250, "g", DAIRY), ingredient("彩椒", 200), ingredient("番茄", 150), ingredient("全麦卷饼", 4, "张", GRAIN), ingredient("生菜", 100), oil(), salt()],
    steps: ["蔬菜洗净切好，熟黑豆沥干。", "彩椒与黑豆放入热锅，加油和盐翻炒热透。", "全麦卷饼单独加热。", "铺上生菜、番茄和热豆蔬菜，卷紧切半。"],
  }),
  recipe({
    id: "chicken-mushroom-noodles", title: "香菇鸡肉汤面", description: "鲜香汤底配鸡肉和面，舒心又方便。", minutes: 15,
    tags: ["高蛋白", "快手", "家常"], tone: "mushroom", emoji: "🥣",
    ingredients: [ingredient("鸡胸肉", 250, "g", PROTEIN), ingredient("鲜香菇", 150), ingredient("小白菜", 250), ingredient("面条", 160, "g", GRAIN), ingredient("姜", 10), oil(), salt()],
    steps: ["鸡肉切薄片，香菇切片，小白菜洗净。", "油锅炒香姜丝和香菇，加水煮沸。", "加入鸡肉与面条，按面条包装时间煮制。", "加小白菜煮熟，确认鸡肉中心全熟后调味出锅。"],
  }),
  recipe({
    id: "tomato-tofu-soba", title: "番茄豆腐荞麦面", description: "番茄鲜汤与豆腐，酸甜开胃的一碗。", minutes: 15,
    tags: ["素食", "高蛋白", "快手", "实惠"], tone: "tomato", emoji: "🍅",
    ingredients: [ingredient("番茄", 350), ingredient("北豆腐", 300, "g", DAIRY), ingredient("荞麦面", 180, "g", GRAIN), ingredient("小葱", 10), oil(), salt()],
    steps: ["番茄切丁，豆腐切块，葱切小段。", "锅内加油炒软番茄，加水煮开。", "加入荞麦面和豆腐，煮至面条熟透。", "加盐和葱花拌匀，趁热食用。"],
  }),
  recipe({
    id: "carrot-egg-fried-rice", title: "胡萝卜鸡蛋炒饭", description: "用熟米饭快速做一餐，粒粒香。", minutes: 15,
    tags: ["快手", "实惠", "家常"], tone: "corn", emoji: "🍚",
    ingredients: [ingredient("熟米饭", 400, "g", GRAIN), ingredient("鸡蛋", 3, "个", PROTEIN), ingredient("胡萝卜", 150), ingredient("熟豌豆", 100), oil(), salt()],
    steps: ["使用妥善冷藏的熟米饭；胡萝卜切小丁，鸡蛋打散。", "热锅加油炒熟蛋液，加入胡萝卜和熟豌豆翻炒。", "加入米饭炒散、充分加热。", "加盐翻匀，确认整锅热透后即食。"],
  }),
  recipe({
    id: "tofu-corn-wrap", title: "香煎豆腐玉米卷", description: "金黄豆腐配玉米生菜，一口刚刚好。", minutes: 15,
    tags: ["素食", "高蛋白", "快手", "实惠"], tone: "corn", emoji: "🌽",
    ingredients: [ingredient("北豆腐", 300, "g", DAIRY), ingredient("熟玉米粒", 100), ingredient("生菜", 150), ingredient("全麦卷饼", 4, "张", GRAIN), oil(), soy()],
    steps: ["豆腐压去多余水分切条，生菜洗净。", "平底锅加油，煎豆腐至两面金黄，用生抽调味。", "玉米和卷饼分别加热。", "把豆腐、玉米和生菜放上饼皮卷起。"],
  }),
  recipe({
    id: "banana-soy-oats", title: "香蕉豆乳燕麦", description: "热豆乳燕麦加香蕉，给早晨一点松弛。", minutes: 10,
    tags: ["早餐", "素食", "快手", "实惠"], tone: "corn", emoji: "🍌",
    ingredients: [ingredient("即食燕麦", 100, "g", GRAIN), ingredient("无糖豆浆", 500, "ml", DAIRY), ingredient("香蕉", 2, "根", VEGETABLE)],
    steps: ["无糖豆浆倒入小锅加热。", "加入即食燕麦，按包装说明煮软。", "香蕉去皮切片，分装燕麦后铺在表面。"],
  }),
  recipe({
    id: "egg-tomato-toast", title: "番茄鸡蛋全麦吐司", description: "熟鸡蛋加新鲜番茄，十分钟准备早餐。", minutes: 10,
    tags: ["早餐", "高蛋白", "快手", "实惠"], tone: "tomato", emoji: "🍞",
    ingredients: [ingredient("全麦面包", 4, "片", GRAIN), ingredient("鸡蛋", 4, "个", PROTEIN), ingredient("番茄", 200), ingredient("生菜", 50), oil(), salt()],
    steps: ["番茄和生菜洗净，番茄切片。", "鸡蛋打散加少量盐，用油煎至全熟。", "面包片加热，夹入鸡蛋与蔬菜。"],
  }),
  recipe({
    id: "corn-tofu-breakfast", title: "玉米豆腐早餐碗", description: "豆腐与熟玉米搭配，早晨也有蔬菜。", minutes: 15,
    tags: ["早餐", "素食", "高蛋白", "快手", "实惠"], tone: "corn", emoji: "🌽",
    ingredients: [ingredient("北豆腐", 250, "g", DAIRY), ingredient("熟玉米粒", 200), ingredient("小番茄", 150), ingredient("全麦面包", 2, "片", GRAIN), oil(), salt()],
    steps: ["豆腐切丁擦干，番茄洗净切开。", "锅内加油煎豆腐，放熟玉米粒炒热，加盐调味。", "配加热的全麦面包和小番茄。"],
  }),
  recipe({
    id: "yogurt-apple-oats", title: "苹果酸奶燕麦碗", description: "酸奶、脆苹果与即食燕麦，免开火组合。", minutes: 10,
    tags: ["早餐", "快手", "高蛋白"], tone: "berry", emoji: "🍎",
    ingredients: [ingredient("原味希腊酸奶", 400, "g", DAIRY), ingredient("苹果", 2, "个", VEGETABLE), ingredient("即食燕麦", 100, "g", GRAIN)],
    steps: ["使用可直接食用的即食燕麦；苹果洗净去核切丁。", "酸奶分装两碗，拌入燕麦。", "铺上苹果丁，即做即吃。"],
  }),
  recipe({
    id: "peanut-banana-toast", title: "花生酱香蕉吐司", description: "咸香花生酱与香蕉，搭配一杯豆浆。", minutes: 10,
    tags: ["早餐", "素食", "高蛋白", "快手"], tone: "mushroom", emoji: "🥜",
    ingredients: [ingredient("全麦面包", 4, "片", GRAIN), ingredient("纯花生酱", 30, "g", SEASONING), ingredient("香蕉", 2, "根", VEGETABLE), ingredient("无糖豆浆", 400, "ml", DAIRY)],
    steps: ["全麦面包轻烤或直接使用。", "均匀抹上纯花生酱，摆上香蕉片。", "将豆浆加热至适宜温度，与吐司一起食用。"],
  }),
  recipe({
    id: "spinach-egg-pancake", title: "菠菜鸡蛋软饼", description: "把一把菠菜揉进早餐软饼里。", minutes: 15,
    tags: ["早餐", "高蛋白", "快手", "实惠"], tone: "green", emoji: "🥞",
    ingredients: [ingredient("菠菜", 150), ingredient("鸡蛋", 3, "个", PROTEIN), ingredient("面粉", 120, "g", GRAIN), oil(), salt()],
    steps: ["菠菜焯熟沥干切碎。", "面粉、鸡蛋、菠菜和盐混合，分次加少量水调成可流动面糊。", "不粘锅刷油，分次摊薄饼。", "每张两面煎至熟透，确保中心无生面糊。"],
  }),
];

const NAME_ALIASES: Record<string, string> = {
  "西红柿": "番茄", "蕃茄": "番茄", "马铃薯": "土豆", "青花菜": "西兰花",
  "花椰菜": "花菜", "大白菜": "白菜", "圆白菜": "卷心菜", "包菜": "卷心菜",
  "洋白菜": "卷心菜", "青葱": "小葱", "香葱": "小葱", "蒜头": "大蒜",
  "白米": "大米", "米": "大米", "胡罗卜": "胡萝卜", "鸡脯肉": "鸡胸肉",
};
const MEAL_NAMES: Record<string, string> = { breakfast: "早餐", lunch: "午餐", dinner: "晚餐", 早餐: "早餐", 午餐: "午餐", 晚餐: "晚餐" };
const DIETS: Record<string, string> = { balanced: "balanced", protein: "protein", vegetarian: "vegetarian", quick: "quick", 家常均衡: "balanced", 高蛋白: "protein", 素食: "vegetarian", 快捷省时: "quick" };
const CATEGORY_ALIASES: Record<string, string> = { 蔬菜: VEGETABLE, 水果: VEGETABLE, 肉类: PROTEIN, 蛋奶: PROTEIN, 水产: PROTEIN, 主食: GRAIN, 谷物: GRAIN, 豆制品: DAIRY, 奶制品: DAIRY, 调料: SEASONING, 调味品: SEASONING };

function cleanString(input: unknown, max = 160): string {
  if (typeof input !== "string") return "";
  return input.replace(/<[^>]*>/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
}

export function normalizeIngredientName(input: string): string {
  const name = cleanString(input, 80).replace(/\s+/g, " ");
  return NAME_ALIASES[name] || name;
}

function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
  return result >>> 0;
}

/** Validate/normalize settings without requiring the built-in library to satisfy them. */
export function validatePreferences(prefs: Preferences): Preferences {
  if (!prefs || !Number.isInteger(prefs.people) || prefs.people < 1 || prefs.people > 8) throw new Error("请选择 1–8 人的用餐人数。");
  if (!Number.isInteger(prefs.days) || prefs.days < 1 || prefs.days > 7) throw new Error("请选择 1–7 天的计划时长。");
  if (!Array.isArray(prefs.meals) || !prefs.meals.length || prefs.meals.length > 3 || prefs.meals.some((meal) => !MEAL_NAMES[meal])) throw new Error("请至少选择一餐：早餐、午餐或晚餐。");
  if (!Number.isFinite(prefs.maxMinutes) || prefs.maxMinutes < 5 || prefs.maxMinutes > 240) throw new Error("请设置合理的备餐时间。");
  if (!Number.isFinite(prefs.budget) || prefs.budget < 0 || prefs.budget > 100000) throw new Error("请设置有效预算。");
  if (!Array.isArray(prefs.avoid) || prefs.avoid.length > 30) throw new Error("忌口项目过多，请保留主要食材。");
  if (!DIETS[prefs.diet]) throw new Error("请选择支持的饮食偏好。");
  const meals = [...new Set(prefs.meals.map((meal) => MEAL_NAMES[meal]))];
  return { ...prefs, diet: DIETS[prefs.diet], meals, avoid: prefs.avoid.map((item) => normalizeIngredientName(String(item))).filter(Boolean) };
}

const AVOID_GROUPS: Record<string, string[]> = {
  海鲜: ["虾", "鱼", "蟹", "贝", "蚝", "蛤", "鱿鱼", "章鱼", "海参", "海鲜"],
  水产: ["虾", "鱼", "蟹", "贝", "蚝", "蛤", "鱿鱼", "章鱼", "海参"],
  坚果: ["花生", "核桃", "杏仁", "腰果", "榛子", "松子", "开心果", "坚果"],
  花生: ["花生"],
  鸡蛋: ["鸡蛋", "蛋黄", "蛋白", "蛋液", "蛋清"],
  蛋: ["鸡蛋", "鸭蛋", "蛋黄", "蛋白", "蛋液", "蛋清"],
  牛奶: ["牛奶", "酸奶", "奶酪", "芝士", "乳酪", "黄油", "奶油"],
  乳制品: ["牛奶", "酸奶", "奶酪", "芝士", "乳酪", "黄油", "奶油"],
  奶: ["牛奶", "酸奶", "奶酪", "芝士", "乳酪", "黄油", "奶油"],
  大豆: ["豆腐", "豆浆", "大豆", "生抽", "酱油", "豆皮", "腐竹"],
  豆制品: ["豆腐", "豆浆", "大豆", "生抽", "酱油", "豆皮", "腐竹"],
  小麦: ["面条", "面包", "卷饼", "面粉", "意大利面", "荞麦面", "生抽", "酱油"],
  麸质: ["面条", "面包", "卷饼", "面粉", "意大利面", "荞麦面", "生抽", "酱油"],
  芝麻: ["芝麻", "香油"],
  猪肉: ["猪肉", "猪瘦肉", "五花肉", "猪排", "排骨", "里脊", "猪油", "火腿", "培根"],
  牛肉: ["牛肉", "牛腩", "牛排", "牛腱"],
  鸡肉: ["鸡肉", "鸡胸", "鸡腿", "鸡翅", "鸡汁"],
  不吃辣: ["辣椒", "辣酱", "辣油", "小米椒", "豆瓣酱"],
};

/** Shared explicit-ingredient guard for local plans, AI responses, and manual choices. */
export function containsAvoided(recipeItem: Pick<Recipe, "ingredients">, avoid: string[]): boolean {
  const names = recipeItem.ingredients.map((item) => normalizeIngredientName(item.name).toLowerCase());
  return avoid.some((value) => {
    const avoided = normalizeIngredientName(value);
    if (!avoided) return false;
    const terms = AVOID_GROUPS[avoided] || [avoided];
    return names.some((name) => terms.some((term) => name.includes(term.toLowerCase())));
  });
}

function eligibleRecipes(prefs: Preferences, recipes: Recipe[], meal: string): Recipe[] {
  return recipes.filter((item) => {
    if (!item || item.minutes > prefs.maxMinutes || !Array.isArray(item.ingredients) || !item.ingredients.length) return false;
    const breakfast = item.tags.includes("早餐") || item.tags.includes("breakfast");
    if (meal === "早餐" ? !breakfast : breakfast) return false;
    if (prefs.diet === "vegetarian" && !item.tags.includes("素食")) return false;
    if (prefs.diet === "protein" && !item.tags.includes("高蛋白")) return false;
    if (prefs.diet === "quick" && item.minutes > Math.min(15, prefs.maxMinutes)) return false;
    return !containsAvoided(item, prefs.avoid);
  });
}

function chooseRecipe(pool: Recipe[], used: Recipe[], seed: string, prefs: Preferences): Recipe {
  const counts = new Map<string, number>();
  used.forEach((item) => counts.set(item.id, (counts.get(item.id) || 0) + 1));
  const perMealBudget = prefs.budget > 0 ? prefs.budget / (prefs.days * prefs.meals.length * prefs.people) : Infinity;
  return [...pool].sort((a, b) => {
    const score = (item: Recipe) => {
      const repeats = counts.get(item.id) || 0;
      const affordable = perMealBudget <= 15 && item.tags.includes("实惠") ? -0.3 : 0;
      return repeats * 10 + affordable + hash(`${seed}:${item.id}`) / 0xffffffff;
    };
    return score(a) - score(b);
  })[0];
}

export function generatePlan(preferences: Preferences, recipes: Recipe[] = RECIPES, seed = 0): MealSlot[] {
  const prefs = validatePreferences(preferences);
  const pools = new Map(prefs.meals.map((meal) => [meal, eligibleRecipes(prefs, recipes, meal)]));
  for (const [meal, pool] of pools) if (!pool.length) throw new Error(`没有符合当前条件的${meal}菜谱，请增加备餐时间、调整偏好，或导入更多符合条件的菜谱。`);
  const plan: MealSlot[] = [];
  for (let day = 0; day < prefs.days; day += 1) {
    for (const meal of prefs.meals) {
      const chosen = chooseRecipe(pools.get(meal)!, plan.map((slot) => slot.recipe), `${seed}:${day}:${meal}`, prefs);
      plan.push({ id: `day-${day}-${meal}`, day, meal, recipe: chosen });
    }
  }
  return plan;
}

export function swapRecipe(slots: MealSlot[], slotId: string, preferences: Preferences, recipes: Recipe[] = RECIPES, seed = 0): MealSlot[] {
  const prefs = validatePreferences(preferences);
  const slot = slots.find((item) => item.id === slotId);
  if (!slot) throw new Error("没有找到要替换的这一餐，请重新生成计划。");
  const meal = MEAL_NAMES[slot.meal];
  if (!meal) throw new Error("这一餐的类型无效。");
  const pool = eligibleRecipes(prefs, recipes, meal).filter((item) => item.id !== slot.recipe.id);
  if (!pool.length) throw new Error("暂时没有符合条件的其他菜谱，可以放宽时间限制或导入更多菜谱。");
  const chosen = chooseRecipe(pool, slots.filter((item) => item.id !== slotId).map((item) => item.recipe), `${seed}:${slotId}:${slot.recipe.id}`, prefs);
  return slots.map((item) => item.id === slotId ? { ...item, recipe: chosen } : item);
}

function normalizeUnit(raw: string): { unit: string; factor: number } {
  const unit = cleanString(raw, 24).trim();
  const lower = unit.toLowerCase();
  if (["kg", "千克", "公斤", "kilogram", "kilograms"].includes(lower)) return { unit: "g", factor: 1000 };
  if (["g", "克", "gram", "grams"].includes(lower)) return { unit: "g", factor: 1 };
  if (["斤"].includes(unit)) return { unit: "g", factor: 500 };
  if (["l", "升", "liter", "litre", "liters", "litres"].includes(lower)) return { unit: "ml", factor: 1000 };
  if (["ml", "毫升", "milliliter", "millilitre", "milliliters", "millilitres"].includes(lower)) return { unit: "ml", factor: 1 };
  if (["个", "枚", "颗", "pcs", "piece", "pieces"].includes(lower)) return { unit: "个", factor: 1 };
  return { unit: unit || "份", factor: 1 };
}

function normalizeCategory(raw: string): string {
  const category = cleanString(raw, 40);
  return CATEGORIES.includes(category) ? category : (CATEGORY_ALIASES[category] || SEASONING);
}

function rounded(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function aggregateIngredients(slots: MealSlot[], people: number): ShoppingItem[] {
  if (!Number.isInteger(people) || people < 1 || people > 8) throw new Error("用餐人数应为 1–8 人。");
  const grouped = new Map<string, ShoppingItem>();
  for (const slot of slots) {
    const recipeItem = slot.recipe;
    if (!recipeItem || !Number.isFinite(recipeItem.servings) || recipeItem.servings <= 0) continue;
    for (const item of recipeItem.ingredients) {
      const name = normalizeIngredientName(item.name);
      if (!name || ["水", "清水", "饮用水", "凉开水", "热水", "water"].includes(name.toLowerCase())) continue;
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
      const normalized = normalizeUnit(item.unit);
      const quantity = item.quantity * normalized.factor * people / recipeItem.servings;
      const key = `${name}\u0000${normalized.unit}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.quantity += quantity;
        if (!existing.recipes.includes(recipeItem.title)) existing.recipes.push(recipeItem.title);
      } else grouped.set(key, {
        id: `ingredient-${encodeURIComponent(name)}-${encodeURIComponent(normalized.unit)}`,
        name,
        quantity,
        unit: normalized.unit,
        category: normalizeCategory(item.category),
        recipes: [recipeItem.title],
      });
    }
  }
  return [...grouped.values()].map((item) => ({ ...item, quantity: rounded(item.quantity) }))
    .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.name.localeCompare(b.name, "zh-CN"));
}

export function formatQuantity(quantity: number, unit: string): string {
  if (!Number.isFinite(quantity)) return "待确认";
  if (unit === "g" && quantity >= 1000) return `${rounded(quantity / 1000)} kg`;
  if (unit === "ml" && quantity >= 1000) return `${rounded(quantity / 1000)} L`;
  const normalized = rounded(quantity);
  return `${normalized}${["g", "ml", "kg", "L"].includes(unit) ? " " : ""}${unit}`;
}

export function shoppingText(items: ShoppingItem[], checked: Set<string> = new Set()): string {
  const lines = ["食刻 · 食材采购清单", "用量为菜谱备料量，请按实际包装和家中余量调整。", ""];
  for (const category of CATEGORIES) {
    const group = items.filter((item) => item.category === category);
    if (!group.length) continue;
    lines.push(category);
    group.forEach((item) => lines.push(`${checked.has(item.id) ? "[x]" : "[ ]"} ${item.name} · ${formatQuantity(item.quantity, item.unit)}`));
    lines.push("");
  }
  return lines.join("\n");
}

type UnknownObject = Record<string, unknown>;
const isObject = (value: unknown): value is UnknownObject => !!value && typeof value === "object" && !Array.isArray(value);
const objectName = (value: unknown): string => typeof value === "string" ? cleanString(value, 80) : isObject(value) ? cleanString(value.name, 80) : "";

function positiveNumber(value: unknown, fallback: number, max: number): number {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\s*\d+(?:\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 && number <= max ? number : fallback;
}

function parseDuration(value: unknown, fallback = 30): number {
  if (typeof value === "number") return positiveNumber(value, fallback, 240);
  if (typeof value !== "string") return fallback;
  const iso = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?$/i);
  if (iso) return Math.min(240, Math.max(1, Number(iso[1] || 0) * 60 + Number(iso[2] || 0)));
  const direct = value.match(/^(\d+(?:\.\d+)?)\s*(?:min|minutes?|分钟|分)?$/i);
  return direct ? positiveNumber(direct[1], fallback, 240) : fallback;
}

function guessCategory(name: string): string {
  if (/豆腐|豆浆|豆奶|奶酪|牛奶|酸奶|鹰嘴豆|黑豆|豆皮|腐竹/.test(name)) return DAIRY;
  if (/鸡蛋|鸭蛋|肉|鸡胸|鸡腿|鱼|虾|蟹|贝|蛋液/.test(name)) return PROTEIN;
  if (/米|面|燕麦|杂粮|红扁豆|荞麦|卷饼/.test(name) && !/玉米|小米椒/.test(name)) return GRAIN;
  if (/油|盐|酱|醋|糖|胡椒|淀粉|咖喱|香料|花椒/.test(name)) return SEASONING;
  return VEGETABLE;
}

function parseImportedIngredient(value: unknown): Ingredient | null {
  if (typeof value === "string") {
    const text = cleanString(value, 160);
    if (!text) return null;
    // 保留无法结构化的原文，1 条表示一条待确认用量的采购项；不猜克重。
    return { name: text, quantity: 1, unit: "条（用量待确认）", category: guessCategory(text) };
  }
  if (!isObject(value)) return null;
  const food = objectName(value.food);
  const note = cleanString(value.note, 100);
  const name = normalizeIngredientName(food || cleanString(value.name, 80) || note || cleanString(value.originalText, 100));
  if (!name) return null;
  const actualQuantity = positiveNumber(value.quantity, 0, 1000000);
  const unit = objectName(value.unit);
  if (!actualQuantity) return { name: note && food ? `${name}（${note}）` : name, quantity: 1, unit: "项（用量待确认）", category: normalizeCategory(objectName(value.category)) === SEASONING ? guessCategory(name) : normalizeCategory(objectName(value.category)) };
  return { name, quantity: actualQuantity, unit: unit || "份", category: objectName(value.category) ? normalizeCategory(objectName(value.category)) : guessCategory(name) };
}

function validSourceUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.toString() : undefined; } catch { return undefined; }
}

/** 支持 Mealie 导出的单份 Recipe、Recipe[]、{data: Recipe[]}、{recipes: Recipe[]}。 */
export function importMealieJson(input: unknown): Recipe[] {
  let raw = input;
  if (typeof raw === "string") {
    if (raw.length > 2_000_000) throw new Error("导入文件超过 2 MB，请拆分后重试。");
    try { raw = JSON.parse(raw); } catch { throw new Error("这不是有效的 JSON 文件，请从 Mealie 导出 JSON 菜谱后重试。"); }
  }
  let entries: unknown[];
  if (Array.isArray(raw)) entries = raw;
  else if (isObject(raw) && Array.isArray(raw.data)) entries = raw.data;
  else if (isObject(raw) && Array.isArray(raw.recipes)) entries = raw.recipes;
  else if (isObject(raw)) entries = [raw];
  else throw new Error("没有找到菜谱数据，支持单份 Mealie 菜谱或菜谱数组。");
  if (entries.length > 100) throw new Error("一次最多导入 100 份菜谱，请拆分后重试。");
  const results: Recipe[] = [];
  for (const rawRecipe of entries) {
    if (!isObject(rawRecipe)) continue;
    const title = cleanString(rawRecipe.name || rawRecipe.title, 100);
    const rawIngredients = rawRecipe.recipeIngredient || rawRecipe.ingredients;
    if (!title || !Array.isArray(rawIngredients) || !rawIngredients.length || rawIngredients.length > 100) continue;
    const ingredients = rawIngredients.map(parseImportedIngredient).filter((item): item is Ingredient => item !== null);
    if (!ingredients.length) continue;
    const instructions = rawRecipe.recipeInstructions || rawRecipe.steps;
    const steps = Array.isArray(instructions) ? instructions.slice(0, 60).map((step) => cleanString(isObject(step) ? step.text : step, 1000)).filter(Boolean) : [];
    const rawTags = Array.isArray(rawRecipe.tags) ? rawRecipe.tags : [];
    const tags = rawTags.slice(0, 16).map(objectName).filter(Boolean);
    const categories = Array.isArray(rawRecipe.recipeCategory) ? rawRecipe.recipeCategory.map(objectName) : [];
    if (categories.some((tag) => /breakfast|早餐/i.test(tag)) && !tags.includes("早餐")) tags.push("早餐");
    const recipeYield = typeof rawRecipe.recipeYield === "string" ? rawRecipe.recipeYield.match(/^(\d+(?:\.\d+)?)\s*(?:人份|份|人|servings?|portions?)?$/i)?.[1] : rawRecipe.recipeYield;
    const servings = positiveNumber(rawRecipe.recipeServings ?? rawRecipe.servings ?? recipeYield, 2, 100);
    const rawId = cleanString(rawRecipe.id || rawRecipe.slug, 100);
    const id = `mealie-${rawId || hash(title + JSON.stringify(ingredients)).toString(36)}`;
    if (results.some((item) => item.id === id)) continue;
    const sourceUrl = validSourceUrl(rawRecipe.orgURL || rawRecipe.url || rawRecipe.sourceUrl);
    results.push({
      id, title,
      description: cleanString(rawRecipe.description, 300) || "从 Mealie 导入的个人菜谱。",
      servings,
      minutes: parseDuration(rawRecipe.totalTime ?? rawRecipe.minutes ?? rawRecipe.performTime, 30),
      tags: [...new Set([...tags, "已导入"])],
      ingredients,
      steps: steps.length ? steps : ["这份菜谱没有导出烹饪步骤，请参考原始菜谱。"],
      tone: "green", emoji: "📖", source: "Mealie 导入", ...(sourceUrl ? { sourceUrl } : {}),
    });
  }
  if (!results.length) throw new Error("没有导入可用菜谱：每份菜谱需要名称和非空食材列表。");
  return results;
}
