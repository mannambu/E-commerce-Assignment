export interface AtwaterCheckResult {
  mismatch: boolean
  declaredCalories: number
  formulaCalories: number
  deviationPercent: number
  message: string | null
}

/**
 * Kiểm tra chênh lệch calo theo công thức Atwater: E = 4*P + 4*C + 9*F (FR-ADM-002).
 * Cảnh báo chỉ kích hoạt khi lệch > 10% (nghiêm ngặt > 10%, đúng 10% không cảnh báo)
 * hoặc khi P = C = F = 0 nhưng calo khai báo != 0.
 */
export function checkAtwaterCalories(
  declaredCalories: number,
  nutrition: { protein: number; carb: number; fat: number }
): AtwaterCheckResult {
  const formulaCalories = 4 * nutrition.protein + 4 * nutrition.carb + 9 * nutrition.fat
  const diff = Math.abs(declaredCalories - formulaCalories)

  if (formulaCalories === 0) {
    const mismatch = declaredCalories !== 0
    return {
      mismatch,
      declaredCalories,
      formulaCalories: 0,
      deviationPercent: mismatch ? 100 : 0,
      message: mismatch
        ? `Cảnh báo Atwater: Calo khai báo (${declaredCalories} kcal) khác 0 trong khi Protein, Carb, Fat đều bằng 0 (công thức = 0 kcal). Vui lòng xác nhận nếu muốn giữ nguyên.`
        : null
    }
  }

  // Strictly > 10%: avoid floating-point false positives at exact 10% boundary.
  const mismatch = diff * 10 > formulaCalories + 1e-9
  const deviationPercent = Math.round((diff / formulaCalories) * 1000) / 10
  return {
    mismatch,
    declaredCalories,
    formulaCalories: Math.round(formulaCalories * 10) / 10,
    deviationPercent,
    message: mismatch
      ? `Cảnh báo Atwater: Calo khai báo (${declaredCalories} kcal) lệch ${deviationPercent}% (> 10%) so với công thức 4P+4C+9F (${Math.round(formulaCalories * 10) / 10} kcal). Vui lòng xác nhận để giữ nguyên mức calo đã nhập.`
      : null
  }
}
