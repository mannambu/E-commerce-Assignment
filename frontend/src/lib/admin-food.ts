import { csv } from './admin.ts';
export const goalLabels: Record<string, string> = { LoseFat: 'Giảm mỡ', GainMuscle: 'Tăng cơ', MaintainWeight: 'Duy trì' };
export const COMMON_ALLERGENS = ['Shellfish', 'Fish', 'Egg', 'Peanut', 'Soy', 'Gluten', 'Dairy', 'Sesame'] as const;
export const allergenLabels: Record<string, string> = {
  Shellfish: 'Giáp xác (Tôm/Cua)',
  Fish: 'Cá',
  Egg: 'Trứng',
  Peanut: 'Đậu phộng',
  Soy: 'Đậu nành',
  Gluten: 'Gluten (Lúa mì)',
  Dairy: 'Sữa',
  Sesame: 'Mè'
};

export type FoodItem = {
  _id: string; name: string; description: string; images: string[]; price: number;
  cost_price?: number | null;
  calories: number;
  nutrition: { protein: number; carb: number; fat: number; };
  ingredients: { name: string; allergyTags: string[]; }[];
  tags: string[]; goalTags?: string[]; stock: number; reservedStock?: number; isActive: boolean;
  version?: number;
  status?: 'on_sale' | 'hidden' | 'oos';
  availability?: { availableQuantity: number; isActive?: boolean; inStock?: boolean; canAddToCart?: boolean; };
  rating?: number; reviewCount?: number;
};

export type FoodForm = {
  name: string; description: string; images: string; price: string; cost_price: string; calories: string; stock: string;
  protein: string; carb: string; fat: string; tags: string; goalTags: string[];
  ingredients: { name: string; allergyTags: string; }[];
};

export function foodToForm(food?: FoodItem): FoodForm {
  return {
    name: food?.name || '', description: food?.description || '', images: food?.images.join('\n') || '',
    price: String(food?.price ?? ''),
    cost_price: food?.cost_price != null ? String(food.cost_price) : '',
    calories: String(food?.calories ?? ''), stock: String(food?.stock ?? ''),
    protein: String(food?.nutrition.protein ?? ''), carb: String(food?.nutrition.carb ?? ''), fat: String(food?.nutrition.fat ?? ''),
    tags: food?.tags.join(', ') || '', goalTags: [...(food?.goalTags || [])],
    ingredients: food?.ingredients.map(item => ({ name: item.name, allergyTags: item.allergyTags.join(', ') })) || [{ name: '', allergyTags: '' }]
  };
}

export function computeAtwaterStatus(
  caloriesRaw: string | number,
  proteinRaw: string | number,
  carbRaw: string | number,
  fatRaw: string | number
) {
  const declared = Number(caloriesRaw);
  const p = Number(proteinRaw);
  const c = Number(carbRaw);
  const f = Number(fatRaw);
  if (![declared, p, c, f].every((v) => Number.isFinite(v) && v >= 0)) {
    return { valid: false, mismatch: false, formulaCalories: 0, deviationPercent: 0, message: null as string | null };
  }
  const formulaCalories = Math.round((4 * p + 4 * c + 9 * f) * 10) / 10;
  const diff = Math.abs(declared - formulaCalories);
  if (formulaCalories === 0) {
    const mismatch = declared !== 0;
    return {
      valid: true,
      mismatch,
      formulaCalories: 0,
      deviationPercent: mismatch ? 100 : 0,
      message: mismatch ? `Calo khai báo (${declared} kcal) khác 0 khi P = C = F = 0.` : null
    };
  }
  const mismatch = diff * 10 > formulaCalories + 1e-9;
  const deviationPercent = Math.round((diff / formulaCalories) * 1000) / 10;
  return {
    valid: true,
    mismatch,
    formulaCalories,
    deviationPercent,
    message: mismatch
      ? `Chênh lệch ${deviationPercent}% (>10%) so với công thức Atwater 4P+4C+9F (${formulaCalories} kcal).`
      : null
  };
}

export function foodPayload(form: FoodForm, reservedStock = 0) {
  if (!form.name.trim() || !form.description.trim()) throw new Error('Tên món và mô tả không được để trống.');
  const numeric = ['price', 'calories', 'stock', 'protein', 'carb', 'fat'] as const;
  if (numeric.some(key => !form[key].trim() || !Number.isFinite(Number(form[key])) || Number(form[key]) < 0)) throw new Error('Giá, calo, tồn kho và dinh dưỡng phải là số không âm.');
  if (Number(form.price) <= 0) throw new Error('Giá phải lớn hơn 0.');
  const costTrimmed = (form.cost_price ?? '').trim();
  if (costTrimmed !== '') {
    const costNum = Number(costTrimmed);
    if (!Number.isFinite(costNum) || costNum < 0 || !Number.isSafeInteger(costNum)) {
      throw new Error('Giá vốn phải là số nguyên VND không âm.');
    }
  }
  if (!Number.isSafeInteger(Number(form.stock))) throw new Error('Tồn kho phải là số nguyên không âm.');
  if (Number(form.stock) < reservedStock) throw new Error(`Tồn kho tổng không được thấp hơn ${reservedStock} phần đang giữ cho đơn chờ.`);
  const images = form.images.split('\n').map(value => value.trim()).filter(Boolean);
  if (!images.length) throw new Error('Cần ít nhất một ảnh món ăn.');
  if (!form.ingredients.length || form.ingredients.some(item => !item.name.trim())) throw new Error('Cần nhập tên cho từng nguyên liệu.');
  return {
    name: form.name.trim(), description: form.description.trim(), images,
    price: Number(form.price),
    ...(costTrimmed !== '' ? { cost_price: Number(costTrimmed) } : {}),
    calories: Number(form.calories), stock: Number(form.stock),
    nutrition: { protein: Number(form.protein), carb: Number(form.carb), fat: Number(form.fat) },
    ingredients: form.ingredients.map(item => ({ name: item.name.trim(), allergyTags: csv(item.allergyTags) })),
    tags: csv(form.tags), goalTags: form.goalTags
  };
}
