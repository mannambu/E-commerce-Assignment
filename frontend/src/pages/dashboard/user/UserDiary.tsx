import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Scale,
  AlertTriangle,
  RotateCcw,
  CheckCircle2,
  TrendingDown,
  TrendingUp,
  Minus,
  Info,
  ShieldAlert,
  Loader2,
  Calendar
} from 'lucide-react';
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  Legend
} from 'recharts';
import Sidebar from '@/components/dashboard/Sidebar';
import Header from '@/components/dashboard/Header';
import api from '@/services/api';
import { apiError } from '@/lib/admin';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Checkbox } from '@/components/ui/Checkbox';
import { cn } from '@/lib/utils';
import { getVietnamLocalDate } from '@/lib/date';
import { useAuth, type UserHealthProfile } from '@/context/AuthContext';

type CalorieEntry = {
  sourceType: 'Order' | 'Manual' | 'Legacy' | 'MealPlan';
  caloriesConsumed: number;
  note?: string;
};

type DailyHistory = {
  date: string;
  caloriesConsumed: number;
  entries: CalorieEntry[];
};

type WeightRecord = {
  date: string;
  weightKg: number;
  trendWeightKg?: number;
  note?: string;
};

type WeightRange = '30d' | '3m' | 'all';

const RANGE_OPTIONS: Array<{ value: WeightRange; label: string }> = [
  { value: '30d', label: '30 ngày' },
  { value: '3m', label: '3 tháng' },
  { value: 'all', label: 'Tất cả' }
];

export default function UserDiary() {
  const { refreshUser } = useAuth();
  const weightInputRef = useRef<HTMLInputElement | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);

  // Calorie State
  const [targetCalories, setTargetCalories] = useState(2000);
  const [todayCalories, setTodayCalories] = useState(0);
  const [, setCalorieHistory] = useState<DailyHistory[]>([]);
  const [calorieDate, setCalorieDate] = useState(() => getVietnamLocalDate());
  const [manualCalories, setManualCalories] = useState('');
  const [calorieNote, setCalorieNote] = useState('');
  const [isSubmittingCalories, setIsSubmittingCalories] = useState(false);

  // Weight & Health Profile State (WF-18)
  const [weightRange, setWeightRange] = useState<WeightRange>('30d');
  const [weightHistory, setWeightHistory] = useState<WeightRecord[]>([]);
  const [allTimeWeightCount, setAllTimeWeightCount] = useState(0);
  const [targetWeightKg, setTargetWeightKg] = useState<number | null>(null);
  const [healthProfile, setHealthProfile] = useState<UserHealthProfile | null>(null);
  const [weightDate, setWeightDate] = useState(() => getVietnamLocalDate());
  const [inputWeight, setInputWeight] = useState('');
  const [weightNote, setWeightNote] = useState('');
  const [weightFieldError, setWeightFieldError] = useState<string | null>(null);
  const [isSubmittingWeight, setIsSubmittingWeight] = useState(false);

  // Fluctuation Alert Modal State (FR-HLT-012)
  const [fluctuationAlert, setFluctuationAlert] = useState<{
    message: string;
    diffKg: number;
    percentDiff: number;
    pendingWeight: number;
    pendingDate: string;
    pendingNote: string;
    referenceWeightKg?: number;
  } | null>(null);
  const [fluctuationConfirmed, setFluctuationConfirmed] = useState(false);

  const fetchWeightSeries = async (range: WeightRange) => {
    const [rangeRes, allRes] = await Promise.all([
      api.get(`/tracking/weight-history?range=${range}`),
      range === 'all' ? Promise.resolve(null) : api.get('/tracking/weight-history?range=all')
    ]);
    const payload = rangeRes.data?.result;
    const rawSeries: WeightRecord[] = Array.isArray(payload?.series)
      ? payload.series
      : Array.isArray(payload)
        ? payload
        : [];
    const sorted = rawSeries
      .map((w: any) => ({
        date: w.date ? String(w.date).slice(0, 10) : '',
        weightKg: Number(w.weightKg || 0),
        trendWeightKg: typeof w.trendWeightKg === 'number' ? w.trendWeightKg : undefined,
        note: w.note || ''
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
    setWeightHistory(sorted);
    if (range === 'all') {
      setAllTimeWeightCount(sorted.length);
    } else if (allRes) {
      const allSeries = allRes.data?.result?.series;
      setAllTimeWeightCount(Array.isArray(allSeries) ? allSeries.length : sorted.length);
    }
    if (payload?.targetWeight !== undefined) {
      setTargetWeightKg(typeof payload.targetWeight === 'number' ? payload.targetWeight : null);
    }
    if (payload?.metrics) {
      setHealthProfile((prev) => ({
        ...(prev || ({} as UserHealthProfile)),
        ...payload.metrics,
        goal: payload.goal || prev?.goal || 'MaintainWeight',
        weightKg: payload.currentWeight ?? prev?.weightKg ?? 0,
        targetWeightKg: payload.targetWeight ?? prev?.targetWeightKg
      }));
      if (payload.metrics.targetCalories) {
        setTargetCalories(Math.round(Number(payload.metrics.targetCalories)));
      }
    }
  };

  const fetchTrackingData = async (rangeOverride?: WeightRange) => {
    const activeRange = rangeOverride ?? weightRange;
    try {
      setIsLoading(true);
      setFetchError(null);
      setWarning(null);

      const [historyCalRes, todayCalRes, userMeRes] = await Promise.all([
        api.get('/tracking/calories'),
        api.get('/tracking/calories/today'),
        api.get('/users/me')
      ]);

      const calResult = historyCalRes.data?.result;
      const rawHistory = Array.isArray(calResult?.history) ? calResult.history : [];
      setCalorieHistory(
        rawHistory.map((item: any) => ({
          date: item.date,
          caloriesConsumed: Number(item.caloriesConsumed || 0),
          entries: Array.isArray(item.entries)
            ? item.entries.map((entry: any) => ({
                sourceType: entry.sourceType || 'Legacy',
                caloriesConsumed: Number(entry.caloriesConsumed || 0),
                note: entry.note
              }))
            : []
        }))
      );
      if (calResult?.targetCalories) {
        setTargetCalories(Math.round(Number(calResult.targetCalories)));
      }

      const todayCal = todayCalRes.data?.result;
      if (todayCal) {
        setTodayCalories(Math.round(Number(todayCal.caloriesConsumed || 0)));
        setScheduleNotice(todayCal.scheduleNotice || calResult?.scheduleNotice || null);
        if (Number.isFinite(Number(todayCal.targetCalories))) {
          setTargetCalories(Math.round(Number(todayCal.targetCalories)));
        }
      }

      const me = userMeRes.data?.result;
      if (me?.healthProfile) {
        setHealthProfile(me.healthProfile);
        if (typeof me.healthProfile.targetWeightKg === 'number') {
          setTargetWeightKg(me.healthProfile.targetWeightKg);
        }
      }

      await fetchWeightSeries(activeRange);
    } catch (error: any) {
      console.error('Lỗi tải dữ liệu nhật ký:', error);
      setFetchError(apiError(error) || 'Không thể tải dữ liệu nhật ký dinh dưỡng và cân nặng.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void fetchTrackingData();
  }, []);

  const latestWeight = useMemo(() => {
    if (weightHistory.length === 0) return null;
    return weightHistory[weightHistory.length - 1];
  }, [weightHistory]);

  const remainingCalories = Math.max(0, targetCalories - todayCalories);
  const isExceededTarget = todayCalories > targetCalories;
  const calorieProgressPercent = Math.min(100, Math.round((todayCalories / (targetCalories || 1)) * 100));

  const handleAddManualCalories = async () => {
    const calories = Number(manualCalories);
    if (!calorieDate || !Number.isFinite(calories) || calories <= 0) {
      setWarning('Vui lòng nhập ngày và lượng calories hợp lệ (> 0).');
      return;
    }

    try {
      setIsSubmittingCalories(true);
      setWarning(null);

      await api.post('/tracking/calories', {
        date: calorieDate,
        caloriesConsumed: calories,
        note: calorieNote.trim()
      });

      setManualCalories('');
      setCalorieNote('');
      const [y, m, d] = calorieDate.split('-');
      setSuccessNotice(`Đã ghi nhận thêm ${calories} kcal vào ngày ${d}/${m}/${y}!`);
      setTimeout(() => setSuccessNotice(null), 3500);

      await fetchTrackingData();
    } catch (error: any) {
      setWarning(apiError(error));
    } finally {
      setIsSubmittingCalories(false);
    }
  };

  const executeWeightUpdate = async (
    weight: number,
    date: string,
    note: string,
    confirmAbnormalChange = false
  ) => {
    setIsSubmittingWeight(true);
    setWeightFieldError(null);
    setWarning(null);

    try {
      const response = await api.put('/tracking/weight', {
        date,
        weightKg: weight,
        ...(note ? { note } : {}),
        ...(confirmAbnormalChange ? { confirmAbnormalChange: true } : {})
      });
      setFluctuationAlert(null);
      setFluctuationConfirmed(false);
      setInputWeight('');
      setWeightNote('');
      const safetyWarning = response.data?.result?.safetyWarning;
      setSuccessNotice(`Đã cập nhật cân nặng ${weight} kg vào ngày ${date}!${safetyWarning ? ' ' + safetyWarning : ''}`);
      setTimeout(() => setSuccessNotice(null), 3500);
      await refreshUser();
      window.dispatchEvent(new Event('fitbite-profile-updated'));
      await fetchTrackingData(weightRange);
    } catch (error: any) {
      const data = error?.response?.data;
      if (error?.response?.status === 409 && (data?.warning || data?.requiresConfirmation)) {
        const abnormalWarning = data.warning;
        setFluctuationAlert({
          message: data.message || abnormalWarning?.message || 'Cân nặng có biến động bất thường.',
          diffKg: Number(abnormalWarning?.diffKg || 0),
          percentDiff: Number(abnormalWarning?.percentDiff || 0),
          pendingWeight: weight,
          pendingDate: date,
          pendingNote: note,
          referenceWeightKg: abnormalWarning?.referenceWeightKg
        });
        setFluctuationConfirmed(false);
      } else {
        const msg = apiError(error);
        if (error?.response?.status === 422) {
          setWeightFieldError(msg);
        } else {
          setWarning(msg);
        }
      }
    } finally {
      setIsSubmittingWeight(false);
    }
  };

  const handleRequestUpdateWeight = async () => {
    setWeightFieldError(null);
    setWarning(null);

    if (!weightDate) {
      setWeightFieldError('Vui lòng chọn ngày đo cân nặng.');
      return;
    }

    const weightNum = Number(inputWeight);
    if (!inputWeight.trim() || !Number.isFinite(weightNum) || weightNum < 25 || weightNum > 300) {
      setWeightFieldError('Cân nặng phải nằm trong khoảng hợp lệ từ 25 đến 300 kg (25–300 kg).');
      return;
    }

    await executeWeightUpdate(weightNum, weightDate, weightNote.trim(), false);
  };

  const handleChangeRange = async (nextRange: WeightRange) => {
    setWeightRange(nextRange);
    try {
      setWarning(null);
      await fetchWeightSeries(nextRange);
    } catch (error) {
      setWarning(apiError(error));
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-screen bg-[#faf8f5]">
        <Sidebar role="user" />
        <div className="flex-1 flex flex-col min-w-0">
          <Header title="Nhật ký dinh dưỡng & Cân nặng" userRole="Người dùng" hideSearch={true} />
          <div role="status" className="flex-1 flex flex-col items-center justify-center p-8 gap-3">
            <Loader2 className="animate-spin text-orange-500" size={40} />
            <p className="text-sm font-medium text-gray-500">Đang tải dữ liệu cân nặng và chỉ số dinh dưỡng...</p>
          </div>
        </div>
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="flex min-h-screen role-page-shell">
        <Sidebar role="user" />
        <div className="flex-1 flex flex-col min-w-0">
          <Header title="Nhật ký dinh dưỡng & Cân nặng" userRole="Người dùng" hideSearch={true} />
          <main className="p-4 sm:p-8 flex-1 flex items-center justify-center">
            <div role="alert" className="bg-white rounded-3xl border border-red-200 p-8 max-w-md w-full text-center space-y-4 shadow-sm">
              <div className="w-14 h-14 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto">
                <AlertTriangle size={28} />
              </div>
              <h2 className="text-lg font-black text-gray-900">Không thể tải dữ liệu theo dõi</h2>
              <p className="text-sm text-red-700">{fetchError}</p>
              <Button onClick={() => void fetchTrackingData()} className="min-h-[44px] rounded-xl px-6">
                <RotateCcw size={16} className="mr-2" /> Thử lại
              </Button>
            </div>
          </main>
        </div>
      </div>
    );
  }

  const chartData = weightHistory.map((item) => ({
    rawDate: item.date,
    date: item.date.split('-').reverse().slice(0, 2).join('/'),
    weight: item.weightKg,
    trend: item.trendWeightKg
  }));

  const isEmptyAllTime = allTimeWeightCount === 0 && weightHistory.length === 0;
  const displayedBmr = healthProfile?.bmr ? Math.round(healthProfile.bmr) : null;
  const displayedTdee = healthProfile?.tdee ? Math.round(healthProfile.tdee) : null;
  const displayedTarget = healthProfile?.targetCalories ? Math.round(healthProfile.targetCalories) : targetCalories;

  return (
    <div className="flex min-h-screen bg-[#faf8f5] relative overflow-hidden">

      {/* Background dải sóng mờ pastel */}
      <div className="pointer-events-none absolute inset-0 w-full h-full z-0 overflow-hidden">
        <svg
          className="w-full h-full"
          viewBox="0 0 1440 900"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id="diary-wave-orange" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#ff9a44" />
              <stop offset="100%" stopColor="#fc6076" />
            </linearGradient>
            <linearGradient id="diary-wave-mint" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#80d0c7" />
              <stop offset="100%" stopColor="#0093e9" />
            </linearGradient>
            <linearGradient id="diary-wave-blue" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#74ebd5" />
              <stop offset="100%" stopColor="#9aceff" />
            </linearGradient>
            <linearGradient id="diary-wave-pink" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#ff9a9e" />
              <stop offset="100%" stopColor="#fecfef" />
            </linearGradient>
          </defs>

          <path
            d="M-100,-50 C300,100 450,280 150,450 C-100,550 -200,300 -100,-50 Z"
            fill="url(#diary-wave-orange)"
            className="opacity-20 blur-3xl"
          />
          <path
            d="M800,-100 C1100,50 1550,150 1550,400 C1300,450 950,250 800,-100 Z"
            fill="url(#diary-wave-mint)"
            className="opacity-15 blur-3xl"
          />
          <path
            d="M-150,550 C200,450 450,700 250,950 C0,1050 -150,850 -150,550 Z"
            fill="url(#diary-wave-blue)"
            className="opacity-15 blur-3xl"
          />
          <path
            d="M900,500 C1250,550 1600,700 1500,1000 C1100,1000 850,750 900,500 Z"
            fill="url(#diary-wave-pink)"
            className="opacity-20 blur-3xl"
          />
        </svg>
      </div>

      <Sidebar role="user" />

      <div className="flex-1 flex flex-col min-w-0 z-10">
        <Header title="Nhật ký dinh dưỡng & Cân nặng" userRole="Người dùng" hideSearch={true} />

        <main className="p-4 sm:p-8 space-y-6 sm:space-y-8 overflow-y-auto min-w-0">
          {scheduleNotice && (
            <div role="status" className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm font-semibold text-blue-900">
              {scheduleNotice}
            </div>
          )}

          {warning && (
            <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800 flex items-center gap-2">
              <AlertTriangle size={18} className="shrink-0 text-red-600" />
              <span>{warning}</span>
            </div>
          )}

          {successNotice && (
            <div role="status" className="rounded-2xl border border-green-200 bg-green-50 p-4 text-sm font-semibold text-green-800 flex items-center gap-2">
              <CheckCircle2 size={18} className="shrink-0 text-green-600" />
              <span>{successNotice}</span>
            </div>
          )}

          {isExceededTarget && (
            <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 text-amber-900 flex items-center gap-3 shadow-xs">
              <AlertTriangle size={24} className="text-amber-600 shrink-0" />
              <div>
                <p className="font-bold text-sm">Cảnh báo: Đã vượt mục tiêu calo trong ngày!</p>
                <p className="text-xs text-amber-800 mt-0.5">
                  Bạn đã nạp {todayCalories.toLocaleString('vi-VN')} kcal (vượt{' '}
                  {(todayCalories - targetCalories).toLocaleString('vi-VN')} kcal so với mục tiêu{' '}
                  {targetCalories.toLocaleString('vi-VN')} kcal). Hãy cân đối lại ở bữa tiếp theo hoặc tăng cường vận động.
                </p>
              </div>
            </div>
          )}

          {/* Calorie Tracking Dashboard */}
          <section className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
            <article className="bg-white/90 backdrop-blur-md p-6 rounded-[28px] shadow-xs border border-white/80 flex flex-col justify-between">
              <div>
                <p className="text-xs font-extrabold text-orange-400 uppercase tracking-wider">CALORIES HÔM NAY</p>
                <p className="text-3xl font-black text-gray-900 mt-2">
                  {todayCalories.toLocaleString('vi-VN')}{' '}
                  <span className="text-xs font-bold text-gray-400">kcal</span>
                </p>
              </div>
              <div className="mt-4">
                <div className="flex justify-between text-xs text-gray-500 mb-1">
                  <span>Tiến độ</span>
                  <span className="font-bold text-orange-600">{calorieProgressPercent}%</span>
                </div>
                <div className="w-full bg-gray-100 h-2.5 rounded-full overflow-hidden">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      isExceededTarget ? 'bg-amber-500' : 'bg-orange-500'
                    )}
                    style={{ width: `${calorieProgressPercent}%` }}
                  />
                </div>
              </div>
            </article>

            <article className="bg-white/90 backdrop-blur-md p-6 rounded-[28px] shadow-xs border border-white/80 flex flex-col justify-between">
              <div>
                <p className="text-xs font-extrabold text-orange-400 uppercase tracking-wider">MỤC TIÊU MỖI NGÀY</p>
                <p className="text-3xl font-black text-gray-900 mt-2">
                  {targetCalories.toLocaleString('vi-VN')}{' '}
                  <span className="text-xs font-bold text-gray-400">kcal</span>
                </p>
              </div>
              <p className="text-xs text-gray-400 font-medium mt-4">
                Được tính toán chuẩn Mifflin-St Jeor & TDEE
              </p>
            </article>

            <article className="bg-white/90 backdrop-blur-md p-6 rounded-[28px] shadow-xs border border-white/80 flex flex-col justify-between">
              <div>
                <p className="text-xs font-extrabold text-orange-400 uppercase tracking-wider">CALORIES CÒN LẠI</p>
                <p
                  className={cn(
                    'text-3xl font-black mt-2',
                    remainingCalories > 0 ? 'text-green-600' : 'text-amber-600'
                  )}
                >
                  {remainingCalories.toLocaleString('vi-VN')}{' '}
                  <span className="text-xs font-bold text-gray-400">kcal</span>
                </p>
              </div>
              <p className="text-xs text-gray-400 font-medium mt-4">
                {remainingCalories > 0 ? 'Dư địa calo cho bữa ăn tiếp theo' : 'Đã đạt hạn mức cho ngày hôm nay'}
              </p>
            </article>
          </section>

          {/* Weight Tracking Section (WF-18) */}
          <section className="bg-white p-5 sm:p-8 rounded-[32px] shadow-xs border border-gray-100 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-center gap-3">
                <Scale size={24} className="text-orange-600 shrink-0" />
                <div>
                  <h2 className="text-xl font-black text-gray-900">Theo dõi cân nặng & Biểu đồ tiến trình (WF-18)</h2>
                  <p className="text-xs text-gray-500">
                    Mỗi ngày chỉ lưu bản ghi mới nhất; tự động tính lại BMR, TDEE và mục tiêu calo (25–300 kg)
                  </p>
                </div>
              </div>

              {latestWeight && (
                <div className="flex items-center gap-3 bg-orange-50/60 px-4 py-2.5 rounded-2xl border border-orange-100 self-start sm:self-auto">
                  <span className="text-xs text-orange-800 font-bold uppercase">Cân nặng gần nhất:</span>
                  <span className="text-lg font-black text-gray-900">{latestWeight.weightKg} kg</span>
                  <span className="text-xs text-gray-500">
                    ({latestWeight.date.split('-').reverse().join('/')})
                  </span>
                </div>
              )}
            </div>

            {/* Synced BMR / TDEE / Target Calories Strip */}
            {healthProfile && displayedBmr !== null && displayedTdee !== null && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4">
                    <p className="text-xs font-bold text-slate-500 uppercase">BMR (Cơ bản)</p>
                    <p className="text-xl font-black text-slate-900 mt-1">
                      {displayedBmr.toLocaleString('vi-VN')} kcal
                    </p>
                  </div>
                  <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4">
                    <p className="text-xs font-bold text-slate-500 uppercase">TDEE (Tiêu hao)</p>
                    <p className="text-xl font-black text-slate-900 mt-1">
                      {displayedTdee.toLocaleString('vi-VN')} kcal
                    </p>
                  </div>
                  <div className="rounded-2xl bg-orange-50/70 border border-orange-100 p-4">
                    <p className="text-xs font-bold text-orange-700 uppercase">Mục tiêu hằng ngày</p>
                    <p className="text-xl font-black text-orange-600 mt-1">
                      {displayedTarget.toLocaleString('vi-VN')} kcal
                    </p>
                  </div>
                </div>

                {healthProfile.targetAdjustedToBmr && (
                  <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-center gap-2.5 font-semibold">
                    <ShieldAlert size={18} className="text-amber-600 shrink-0" />
                    <span>{healthProfile.safetyWarning || 'Target đã nâng lên = BMR để đảm bảo an toàn'}</span>
                  </div>
                )}

                {healthProfile.pendingGoalChange && (
                  <div className="p-3.5 rounded-2xl bg-blue-50 border border-blue-200 text-blue-900 text-xs flex items-center gap-2.5">
                    <Calendar size={18} className="text-blue-600 shrink-0" />
                    <span>
                      Mục tiêu mới dự kiến áp dụng từ tuần tới ({healthProfile.pendingGoalChange.effectiveFromDate} –{' '}
                      {healthProfile.pendingGoalChange.effectiveEndDate}):{' '}
                      <strong>{Math.round(healthProfile.pendingGoalChange.targetCalories).toLocaleString('vi-VN')} kcal/ngày</strong>.
                    </span>
                  </div>
                )}

                <p className="text-xs text-slate-500 flex items-start gap-1.5">
                  <Info size={14} className="text-slate-400 shrink-0 mt-0.5" />
                  <span>
                    Miễn trừ trách nhiệm y tế: Chỉ số BMR/TDEE/Target mang tính tham khảo hỗ trợ dinh dưỡng (Mifflin-St Jeor), không thay thế chẩn đoán hay chỉ định y khoa từ bác sĩ.
                  </span>
                </p>
              </div>
            )}

            {/* Weight Input Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleRequestUpdateWeight();
              }}
              className="space-y-3 pt-2"
            >
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <Input
                  label="Ngày đo"
                  type="date"
                  value={weightDate}
                  onChange={(e) => setWeightDate(e.target.value)}
                />
                <Input
                  ref={weightInputRef}
                  label="Cân nặng (25–300 kg)"
                  type="number"
                  step="0.1"
                  placeholder="Ví dụ: 68.5"
                  value={inputWeight}
                  error={weightFieldError || undefined}
                  onChange={(e) => {
                    setInputWeight(e.target.value);
                    if (weightFieldError) setWeightFieldError(null);
                  }}
                />
                <Input
                  label="Ghi chú (tuỳ chọn)"
                  placeholder="Ví dụ: Đo buổi sáng sau khi ngủ dậy"
                  value={weightNote}
                  maxLength={300}
                  onChange={(e) => setWeightNote(e.target.value)}
                />
                <div className="flex items-end">
                  <Button
                    type="submit"
                    disabled={isSubmittingWeight}
                    className="w-full min-h-[44px] rounded-xl"
                  >
                    {isSubmittingWeight ? 'Đang lưu...' : 'Cập nhật cân nặng'}
                  </Button>
                </div>
              </div>
            </form>

            {/* Range Selector Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-gray-100">
              <h3 className="text-sm font-bold text-gray-800">Biểu đồ tiến trình cân nặng</h3>
              <div className="flex items-center gap-1.5 bg-gray-100 p-1 rounded-xl" role="tablist" aria-label="Khoảng thời gian biểu đồ cân nặng">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="tab"
                    aria-selected={weightRange === opt.value}
                    onClick={() => void handleChangeRange(opt.value)}
                    className={cn(
                      'px-3.5 py-2 rounded-lg text-xs font-bold transition-all min-h-[44px]',
                      weightRange === opt.value
                        ? 'bg-white text-orange-600 shadow-xs'
                        : 'text-gray-600 hover:text-gray-900'
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Empty State vs Populated Chart */}
            {isEmptyAllTime ? (
              <div className="py-12 px-4 rounded-3xl bg-orange-50/40 border border-dashed border-orange-200 text-center space-y-4">
                <div className="w-16 h-16 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center mx-auto">
                  <Scale size={32} />
                </div>
                <div className="space-y-1">
                  <h4 className="text-base font-black text-gray-900">Chưa có dữ liệu cân nặng</h4>
                  <p className="text-xs text-gray-500 max-w-md mx-auto">
                    Hãy ghi lại cân nặng hôm nay để theo dõi xu hướng cơ thể và tự động đồng bộ mức calo mục tiêu hằng ngày.
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={() => weightInputRef.current?.focus()}
                  className="min-h-[44px] rounded-xl px-6"
                >
                  <Plus size={16} className="mr-1.5" /> Ghi cân nặng đầu tiên
                </Button>
              </div>
            ) : weightHistory.length === 0 ? (
              <div className="py-10 px-4 rounded-2xl bg-gray-50 border border-gray-100 text-center space-y-2">
                <p className="text-sm font-bold text-gray-700">Chưa có bản ghi trong khoảng thời gian đã chọn</p>
                <p className="text-xs text-gray-500">Thử chuyển sang tab "3 tháng" hoặc "Tất cả" để xem dữ liệu cũ hơn.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {weightHistory.length === 1 && (
                  <p className="text-xs text-gray-500 bg-slate-50 px-3 py-2 rounded-xl border border-slate-100">
                    Cần ít nhất 2 ngày đo cân nặng để vẽ đường xu hướng và mốc mục tiêu trên biểu đồ.
                  </p>
                )}
                <div className="h-[280px] w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData} margin={{ top: 12, right: 16, left: 0, bottom: 8 }}>
                      <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#f0f0f0" />
                      <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fill: '#6b7280', fontSize: 12 }} />
                      <YAxis
                        axisLine={false}
                        tickLine={false}
                        tick={{ fill: '#6b7280', fontSize: 12 }}
                        domain={['dataMin - 2', 'dataMax + 2']}
                        unit=" kg"
                      />
                      <Tooltip
                        contentStyle={{
                          borderRadius: '16px',
                          border: '1px solid #e5e7eb',
                          boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)'
                        }}
                        labelFormatter={(label, payload) => {
                          const raw = payload?.[0]?.payload?.rawDate;
                          return raw ? `Ngày: ${String(raw).split('-').reverse().join('/')}` : `Ngày: ${label}`;
                        }}
                        formatter={(val: any, name: any) => [
                          `${val} kg`,
                          name === 'trend' ? 'Đường xu hướng' : 'Cân nặng'
                        ]}
                      />
                      <Legend />
                      <Line
                        name="Cân nặng (kg)"
                        type="monotone"
                        dataKey="weight"
                        stroke="#f97316"
                        strokeWidth={3}
                        dot={{ r: 5, fill: '#f97316', strokeWidth: 2, stroke: '#fff' }}
                        activeDot={{ r: 7 }}
                      />
                      {chartData.length >= 2 && (
                        <Line
                          name="Đường xu hướng"
                          type="linear"
                          dataKey="trend"
                          stroke="#0d9488"
                          strokeWidth={2}
                          strokeDasharray="6 4"
                          dot={false}
                        />
                      )}
                      {chartData.length >= 2 && targetWeightKg !== null && (
                        <ReferenceLine
                          y={targetWeightKg}
                          stroke="#6366f1"
                          strokeDasharray="4 4"
                          strokeWidth={2}
                          label={{
                            value: `Mốc mục tiêu: ${targetWeightKg} kg`,
                            position: 'insideTopRight',
                            fill: '#4f46e5',
                            fontSize: 12,
                            fontWeight: 700
                          }}
                        />
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {/* Accessible Weight Data Table (FR-TRK-004, NFR-USA-006) */}
            <div className="pt-4 space-y-2">
              <h3 className="text-sm font-bold text-gray-800">Bảng dữ liệu lịch sử cân nặng</h3>
              <div className="overflow-x-auto border border-gray-100 rounded-2xl">
                <table className="w-full min-w-[540px] text-left text-xs" aria-label="Bảng dữ liệu lịch sử cân nặng">
                  <thead className="bg-gray-50 border-b border-gray-100 text-gray-600 uppercase font-bold">
                    <tr>
                      <th scope="col" className="py-3 px-4">Ngày</th>
                      <th scope="col" className="py-3 px-4">Cân nặng (kg)</th>
                      <th scope="col" className="py-3 px-4">Thay đổi</th>
                      <th scope="col" className="py-3 px-4">Ghi chú</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50 text-gray-700 font-semibold">
                    {weightHistory.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-gray-400">
                          Chưa có bản ghi cân nặng nào.
                        </td>
                      </tr>
                    ) : (
                      weightHistory
                        .slice()
                        .reverse()
                        .map((w, idx, arr) => {
                          const prev = arr[idx + 1];
                          const diff = prev ? Number((w.weightKg - prev.weightKg).toFixed(1)) : null;

                          return (
                            <tr key={w.date} className="hover:bg-gray-50/50">
                              <td className="py-3 px-4">{w.date.split('-').reverse().join('/')}</td>
                              <td className="py-3 px-4 font-bold text-gray-900">{w.weightKg} kg</td>
                              <td className="py-3 px-4">
                                {diff === null ? (
                                  <span className="text-gray-400">—</span>
                                ) : diff > 0 ? (
                                  <span className="text-amber-700 inline-flex items-center gap-1 font-bold">
                                    <TrendingUp size={14} /> +{diff} kg
                                  </span>
                                ) : diff < 0 ? (
                                  <span className="text-green-700 inline-flex items-center gap-1 font-bold">
                                    <TrendingDown size={14} /> {diff} kg
                                  </span>
                                ) : (
                                  <span className="text-gray-500 inline-flex items-center gap-1">
                                    <Minus size={14} /> 0 kg
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-gray-500 font-normal">{w.note || '—'}</td>
                            </tr>
                          );
                        })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {/* Manual Calorie Entry Form */}
          <section className="bg-white/90 backdrop-blur-md p-5 sm:p-8 rounded-[32px] shadow-xs border border-white/80 space-y-6">
            <div className="flex items-center gap-3">
              <Plus size={22} className="text-gray-900" />
              <h2 className="text-xl font-black text-gray-900">Ghi nhận calories từ món ăn ngoài thực đơn</h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <Input
                label="Ngày nạp"
                type="date"
                value={calorieDate}
                onChange={(e) => setCalorieDate(e.target.value)}
              />
              <Input
                label="Lượng calories (kcal)"
                type="number"
                placeholder="Ví dụ: 450"
                value={manualCalories}
                onChange={(e) => setManualCalories(e.target.value)}
              />
              <div className="md:col-span-2">
                <Input
                  label="Ghi chú món ăn"
                  placeholder="Ví dụ: Cơm trưa với gia đình, trà sữa ít đường..."
                  value={calorieNote}
                  onChange={(e) => setCalorieNote(e.target.value)}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <Button
                onClick={() => void handleAddManualCalories()}
                disabled={isSubmittingCalories}
                className="rounded-xl px-6 min-h-[44px]"
              >
                {isSubmittingCalories ? 'Đang lưu...' : 'Lưu vào nhật ký calories'}
              </Button>
            </div>
          </section>

        </main>
      </div>

      {/* Modal Cảnh báo Biến động Cân nặng */}
      {fluctuationAlert && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs" role="dialog" aria-modal="true" aria-labelledby="fluctuation-title">
          <div className="bg-white rounded-[32px] p-6 sm:p-8 max-w-md w-full space-y-6 shadow-2xl">
            <div className="flex items-center gap-3 text-amber-600">
              <div className="w-12 h-12 rounded-2xl bg-amber-50 flex items-center justify-center shrink-0">
                <AlertTriangle size={26} />
              </div>
              <h3 id="fluctuation-title" className="text-xl font-black text-gray-900 leading-tight">
                Cảnh báo biến động cân nặng bất thường
              </h3>
            </div>

            <p className="text-xs sm:text-sm text-gray-600 leading-relaxed">
              {fluctuationAlert.message}
            </p>

            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
              <p className="font-bold">Chi tiết chênh lệch:</p>
              <p>
                Mới: <strong>{fluctuationAlert.pendingWeight} kg</strong> · Trước đó:{' '}
                <strong>{fluctuationAlert.referenceWeightKg ?? '—'} kg</strong> (chênh{' '}
                <strong>{fluctuationAlert.diffKg} kg</strong> / <strong>{fluctuationAlert.percentDiff}%</strong>).
              </p>
            </div>

            <div className="pt-1">
              <Checkbox
                id="confirm-fluctuation"
                checked={fluctuationConfirmed}
                onChange={(e) => setFluctuationConfirmed(e.target.checked)}
                label="Tôi xác nhận số liệu cân nặng này là chính xác và muốn lưu lại."
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button
                variant="outline"
                onClick={() => setFluctuationAlert(null)}
                className="rounded-xl px-5 text-sm min-h-[44px]"
              >
                Hủy bỏ
              </Button>
              <Button
                disabled={!fluctuationConfirmed || isSubmittingWeight}
                onClick={() =>
                  void executeWeightUpdate(
                    fluctuationAlert.pendingWeight,
                    fluctuationAlert.pendingDate,
                    fluctuationAlert.pendingNote,
                    true
                  )
                }
                className="rounded-xl px-5 text-sm bg-orange-600 hover:bg-orange-700 text-white min-h-[44px]"
              >
                {isSubmittingWeight ? 'Đang lưu...' : 'Xác nhận lưu'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}