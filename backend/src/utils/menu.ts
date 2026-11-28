import type Food from '~/models/schemas/Food.schema'
import { normalizeSearchText, MealSlot, NutritionSnapshot } from '~/models/schemas/common'

export const mealRatios: Record<MealSlot, number> = { Breakfast: 0.25, Lunch: 0.35, Dinner: 0.3, Snack: 0.1 }
export function foodAllowed(food: Food, restrictions: string[]) {
  const rules = restrictions.map(normalizeSearchText)
  const source = [
    ...food.tags,
    ...food.ingredients.map((i) => i.name),
    ...food.ingredients.flatMap((i) => i.allergyTags)
  ]
    .map(normalizeSearchText)
    .join(' | ')
  return rules.every((rule) =>
    ['vegan', 'an chay'].includes(rule)
      ? food.tags.some((tag) => normalizeSearchText(tag).includes('vegan'))
      : !source.includes(rule)
  )
}
export function macroDistance(n: NutritionSnapshot) {
  const energy = n.protein * 4 + n.carb * 4 + n.fat * 9
  const percentages = energy
    ? { protein: (n.protein * 400) / energy, carb: (n.carb * 400) / energy, fat: (n.fat * 900) / energy }
    : { protein: 0, carb: 0, fat: 0 }
  return {
    percentages,
    distance: Math.abs(percentages.protein - 30) + Math.abs(percentages.carb - 40) + Math.abs(percentages.fat - 30)
  }
}
export function menuTotals(
  meals: Array<{ calories: number; nutrition: NutritionSnapshot; quantity: number }>,
  target: number
) {
  const totals = meals.reduce(
    (sum, meal) => ({
      calories: sum.calories + meal.calories * meal.quantity,
      protein: sum.protein + meal.nutrition.protein * meal.quantity,
      carb: sum.carb + meal.nutrition.carb * meal.quantity,
      fat: sum.fat + meal.nutrition.fat * meal.quantity
    }),
    { calories: 0, protein: 0, carb: 0, fat: 0 }
  )
  const { percentages } = macroDistance(totals)
  const outsideTarget = target > 0 && Math.abs(totals.calories - target) > target * 0.1
  const outsideMacro =
    Math.abs(percentages.protein - 30) > 5 || Math.abs(percentages.carb - 40) > 5 || Math.abs(percentages.fat - 30) > 5
  return {
    totalCalories: totals.calories,
    nutrition: { protein: totals.protein, carb: totals.carb, fat: totals.fat },
    macroPercentages: percentages,
    targetCalories: target,
    deltaCalories: totals.calories - target,
    outsideTarget,
    approximate: outsideTarget || outsideMacro,
    warnings: [
      ...(outsideTarget ? ['Năng lượng ngoài ±10% Target; cần xác nhận giữ lựa chọn'] : []),
      ...(outsideMacro ? ['Macro chưa đạt 30/40/30 với dung sai ±5 điểm %'] : [])
    ]
  }
}

export function suggestDay(foods: Food[], target: number, counts: Map<string, number>, weekly: boolean) {
  const used = new Set<string>()
  const meals = Object.entries(mealRatios).map(([slot, ratio]) => {
    const candidates = foods.filter(
      (f) =>
        !used.has(String(f._id)) &&
        (counts.get(String(f._id)) || 0) < f.stock - (f.reservedStock || 0) &&
        (!weekly || (counts.get(String(f._id)) || 0) < 2)
    )
    const score = (f: Food) =>
      Math.abs(f.calories - target * ratio) / Math.max(1, target * ratio) + macroDistance(f.nutrition).distance / 100
    candidates.sort((a, b) => score(a) - score(b) || String(a._id).localeCompare(String(b._id)))
    const selected = candidates[0]
    if (selected) {
      used.add(String(selected._id))
      counts.set(String(selected._id), (counts.get(String(selected._id)) || 0) + 1)
    }
    return {
      slot: slot as MealSlot,
      targetCalories: Math.round(target * ratio),
      food: selected
        ? {
            _id: selected._id,
            name: selected.name,
            calories: selected.calories,
            price: selected.price,
            nutrition: selected.nutrition,
            images: selected.images
          }
        : null
    }
  })
  const totals = menuTotals(
    meals.flatMap((m) => (m.food ? [{ ...m.food, quantity: 1 }] : [])),
    target
  )
  const incomplete = meals.some((m) => !m.food)
  return {
    meals,
    ...totals,
    approximate: totals.approximate || incomplete,
    insufficientFoods: incomplete,
    warnings: [...totals.warnings, ...(incomplete ? ['Quá ít món hợp; liên hệ cố vấn qua kênh hỗ trợ'] : [])]
  }
}
