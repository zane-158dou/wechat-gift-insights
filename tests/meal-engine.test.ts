import test from "node:test";
import assert from "node:assert/strict";
import { RECIPES, generatePlan, swapRecipe, aggregateIngredients, formatQuantity, importMealieJson, shoppingText, validatePreferences, containsAvoided } from "../lib/meal-engine.ts";
import type { Preferences, Recipe, MealSlot } from "../lib/meal-engine.ts";

const prefs: Preferences = { people: 2, days: 3, meals: ["午餐", "晚餐"], diet: "balanced", avoid: [], maxMinutes: 30, budget: 150 };
const base: Recipe = { id: "base", title: "测试餐", description: "测试", servings: 2, minutes: 15, tags: ["素食"], ingredients: [], steps: ["煮熟"], tone: "green", emoji: "🥗" };
const slot = (recipe: Recipe, id = recipe.id): MealSlot => ({ id, day: 0, meal: "晚餐", recipe });

test("plans requested meals deterministically, respecting time and providing diversity", () => {
  const plan = generatePlan(prefs, RECIPES, 123);
  assert.equal(plan.length, 6);
  assert.deepEqual(plan.map((item) => item.day), [0, 0, 1, 1, 2, 2]);
  assert.deepEqual(plan, generatePlan(prefs, RECIPES, 123));
  assert.equal(new Set(plan.map((item) => item.recipe.id)).size, 6);
  assert.ok(plan.every((item) => item.recipe.minutes <= 30));
  assert.ok(plan.every((item) => !item.recipe.tags.includes("早餐")));
});

test("explicit dietary exclusions cover aliases and ingredient families", () => {
  const plan = generatePlan({ ...prefs, diet: "vegetarian", avoid: ["西红柿", "花生"], maxMinutes: 30, meals: ["早餐", "午餐", "晚餐"] });
  assert.equal(plan.length, 9);
  assert.ok(plan.every((item) => item.recipe.tags.includes("素食")));
  assert.ok(plan.every((item) => item.recipe.ingredients.every((ingredient) => !/番茄|西红柿|花生/.test(ingredient.name))));
  const soyFree = generatePlan({ ...prefs, avoid: ["大豆", "海鲜"], maxMinutes: 45 });
  assert.ok(soyFree.every((item) => item.recipe.ingredients.every((ingredient) => !/豆腐|豆浆|生抽|虾|鱼/.test(ingredient.name))));
  assert.ok(containsAvoided({ ingredients: [{ name: "番茄", quantity: 1, unit: "个", category: "蔬菜水果" }] }, ["西红柿"]));
  assert.ok(containsAvoided({ ingredients: [{ name: "猪瘦肉", quantity: 100, unit: "g", category: "肉蛋水产" }] }, ["猪肉"]));
});

test("impossible preferences fail instead of silently ignoring restrictions", () => {
  assert.throws(() => generatePlan({ ...prefs, meals: [] }), /至少选择/);
  assert.throws(() => generatePlan({ ...prefs, people: 0 }), /1–8/);
  assert.throws(() => generatePlan({ ...prefs, maxMinutes: 5 }), /没有符合/);
  assert.throws(() => generatePlan(prefs, []), /没有符合/);
});

test("restoring valid settings is independent of recipes available in the built-in library", () => {
  const customSettings = { ...prefs, maxMinutes: 5 };
  assert.deepEqual(validatePreferences(customSettings), customSettings);
  assert.throws(() => generatePlan(customSettings), /没有符合/);
});

test("swap changes only the selected meal and respects preferences", () => {
  const plan = generatePlan(prefs);
  const changed = swapRecipe(plan, plan[1].id, prefs, RECIPES, 2);
  assert.notEqual(changed[1].recipe.id, plan[1].recipe.id);
  assert.deepEqual(changed[0], plan[0]);
  assert.deepEqual(changed[2], plan[2]);
});

test("ingredient aggregation scales actual servings and merges compatible units and aliases", () => {
  const a = { ...base, id: "a", title: "番茄汤", ingredients: [{ name: "西红柿", quantity: 0.5, unit: "kg", category: "蔬菜" }, { name: "豆浆", quantity: 0.5, unit: "L", category: "豆制品" }] };
  const b = { ...base, id: "b", title: "番茄饭", servings: 4, ingredients: [{ name: "番茄", quantity: 400, unit: "克", category: "蔬菜水果" }, { name: "豆浆", quantity: 200, unit: "ml", category: "豆奶制品" }, { name: "水", quantity: 300, unit: "ml", category: "调味配料" }] };
  const items = aggregateIngredients([slot(a), slot(b)], 4);
  assert.equal(items.length, 2);
  const tomatoes = items.find((item) => item.name === "番茄")!;
  assert.equal(tomatoes.quantity, 1400);
  assert.equal(tomatoes.unit, "g");
  assert.equal(formatQuantity(tomatoes.quantity, tomatoes.unit), "1.4 kg");
  assert.equal(items.find((item) => item.name === "豆浆")!.quantity, 1200);
  assert.deepEqual(tomatoes.recipes, ["番茄汤", "番茄饭"]);
});

test("same recipe in different meals adds quantities but deduplicates recipe labels", () => {
  const recipe = { ...base, ingredients: [{ name: "鸡蛋", quantity: 3, unit: "个", category: "肉蛋水产" }] };
  const items = aggregateIngredients([slot(recipe, "a"), slot(recipe, "b")], 1);
  assert.equal(items[0].quantity, 3);
  assert.deepEqual(items[0].recipes, ["测试餐"]);
  assert.match(shoppingText(items, new Set([items[0].id])), /\[x\] 鸡蛋 · 3个/);
});

test("Mealie nested food/unit/instruction import preserves declared quantities and sanitizes text", () => {
  const result = importMealieJson({ data: [{ name: "<b>番茄饭</b>", slug: "tomato", recipeServings: 3, totalTime: "PT1H5M", tags: [{ name: "素食" }], recipeIngredient: [{ quantity: 0.5, food: { name: "西红柿" }, unit: { name: "kg" }, note: "切块" }], recipeInstructions: [{ text: "<em>煮熟</em>" }], orgURL: "javascript:alert(1)" }] });
  assert.equal(result.length, 1);
  assert.equal(result[0].title, "番茄饭");
  assert.equal(result[0].servings, 3);
  assert.equal(result[0].minutes, 65);
  assert.equal(result[0].ingredients[0].name, "番茄");
  assert.deepEqual(result[0].steps, ["煮熟"]);
  assert.equal(result[0].sourceUrl, undefined);
  assert.equal(aggregateIngredients([slot(result[0])], 3)[0].quantity, 500);
});

test("unstructured quantities are labeled unknown; malformed imports fail cleanly", () => {
  const result = importMealieJson({ name: "家传菜", recipeYield: "4 人份", recipeIngredient: ["盐适量", { food: { name: "番茄" }, quantity: 0, note: "按需" }] });
  assert.equal(result[0].servings, 4);
  assert.ok(result[0].ingredients.every((item) => item.unit.includes("待确认")));
  assert.throws(() => importMealieJson("<html>not json</html>"), /有效的 JSON/);
  assert.throws(() => importMealieJson({ name: "空菜谱" }), /没有导入/);
  assert.throws(() => importMealieJson(new Array(101).fill({})), /100 份/);
});
