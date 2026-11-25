import { ActivityLevel, HealthGoal } from '~/models/schemas/User.schema'
import { HealthSettingsConfig } from '~/models/schemas/Settings.schema'
import { toLocalDate } from '~/models/schemas/common'

export const DEFAULT_ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  Sedentary: 1.2,
  Light: 1.375,
  Moderate: 1.55,
  Active: 1.725,
  'Very Active': 1.9
}

export const DEFAULT_HEALTH_SETTINGS: HealthSettingsConfig = {
  activityMultipliers: { ...DEFAULT_ACTIVITY_MULTIPLIERS },
  loseFatDeficitPercent: 15,
  gainMuscleSurplusPercent: 10
}

const MACRO_RATIOS: Record<HealthGoal, { protein: number; carb: number; fat: number }> = {
  LoseFat: { protein: 0.4, carb: 0.3, fat: 0.3 },
  GainMuscle: { protein: 0.3, carb: 0.45, fat: 0.25 },
  MaintainWeight: { protein: 0.3, carb: 0.4, fat: 0.3 }
}

const round1 = (value: number) => Math.round(value * 10) / 10

export function getCalendarWeekBoundsVN(now = new Date()) {
  const today = toLocalDate(now)
  const [y, m, d] = today.split('-').map(Number)
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  const dayOfWeek = utcDay === 0 ? 7 : utcDay // 1 = Thứ Hai .. 7 = Chủ Nhật
  const formatOffset = (offsetDays: number) => toLocalDate(new Date(Date.UTC(y, m - 1, d + offsetDays, 12, 0, 0)))
  const weekStartOffset = -(dayOfWeek - 1)
  return {
    today,
    dayOfWeek,
    weekStart: formatOffset(weekStartOffset),
    weekEnd: formatOffset(weekStartOffset + 6),
    nextWeekStart: formatOffset(weekStartOffset + 7),
    nextWeekEnd: formatOffset(weekStartOffset + 13)
  }
}

export function calculateHealthMetrics(
  profile: {
    gender: 'Male' | 'Female'
    age: number
    heightCm: number
    weightKg: number
    activityLevel: ActivityLevel
    goal: HealthGoal
  },
  healthConfig?: Partial<HealthSettingsConfig>
) {
  if (
    !profile ||
    (profile.gender !== 'Male' && profile.gender !== 'Female') ||
    profile.age === undefined ||
    profile.age === null ||
    !Number.isFinite(Number(profile.age)) ||
    profile.heightCm === undefined ||
    profile.heightCm === null ||
    !Number.isFinite(Number(profile.heightCm)) ||
    profile.weightKg === undefined ||
    profile.weightKg === null ||
    !Number.isFinite(Number(profile.weightKg)) ||
    !profile.activityLevel ||
    !profile.goal
  ) {
    throw new Error('Chưa đủ dữ liệu để tính chỉ số')
  }

  const age = Number(profile.age)
  const heightCm = Number(profile.heightCm)
  const weightKg = Number(profile.weightKg)

  const bmrRaw =
    profile.gender === 'Male'
      ? 10 * weightKg + 6.25 * heightCm - 5 * age + 5
      : 10 * weightKg + 6.25 * heightCm - 5 * age - 161

  const multipliers = healthConfig?.activityMultipliers ?? DEFAULT_ACTIVITY_MULTIPLIERS
  const activityMultiplier = multipliers[profile.activityLevel] ?? DEFAULT_ACTIVITY_MULTIPLIERS[profile.activityLevel] ?? 1.2
  const tdeeRaw = bmrRaw * activityMultiplier

  const loseFatDeficitPercent = healthConfig?.loseFatDeficitPercent ?? DEFAULT_HEALTH_SETTINGS.loseFatDeficitPercent
  const gainMuscleSurplusPercent = healthConfig?.gainMuscleSurplusPercent ?? DEFAULT_HEALTH_SETTINGS.gainMuscleSurplusPercent

  // Target theo mục tiêu: LoseFat -15% (hoặc cấu hình Admin -15..-20%), GainMuscle +10%, MaintainWeight 0% (FR-HLT-007)
  let targetCaloriesRaw: number
  if (profile.goal === 'LoseFat') {
    targetCaloriesRaw = tdeeRaw * (1 - loseFatDeficitPercent / 100)
  } else if (profile.goal === 'GainMuscle') {
    targetCaloriesRaw = tdeeRaw * (1 + gainMuscleSurplusPercent / 100)
  } else {
    targetCaloriesRaw = tdeeRaw
  }

  const bmr = Math.round(bmrRaw)
  const tdee = Math.round(tdeeRaw)

  // Sàn an toàn: Target >= BMR kèm cờ cảnh báo khi Target thấp hơn BMR (FR-HLT-008)
  let targetCalories = Math.round(targetCaloriesRaw)
  let targetAdjustedToBmr = false

  if (targetCalories < bmr || targetCaloriesRaw < bmrRaw) {
    targetCalories = bmr
    targetAdjustedToBmr = true
  }

  const macroRatio = MACRO_RATIOS[profile.goal] ?? MACRO_RATIOS.MaintainWeight

  return {
    bmr,
    tdee,
    targetCalories,
    targetAdjustedToBmr,
    safetyWarning: targetAdjustedToBmr ? 'Target đã nâng lên = BMR để đảm bảo an toàn' : null,
    exactMetrics: {
      bmr: round1(bmrRaw),
      tdee: round1(tdeeRaw),
      targetCalories: round1(targetAdjustedToBmr ? bmrRaw : targetCaloriesRaw)
    },
    macroDistribution: {
      protein: Math.round((targetCalories * macroRatio.protein) / 4),
      carb: Math.round((targetCalories * macroRatio.carb) / 4),
      fat: Math.round((targetCalories * macroRatio.fat) / 9)
    }
  }
}
