import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend
} from 'recharts';
import {
  FileSpreadsheet,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  ArrowLeft,
  Download,
  Loader2,
  TrendingUp,
  Wallet,
  PackageCheck,
  Utensils
} from 'lucide-react';
import Sidebar from '@/components/dashboard/Sidebar';
import Header from '@/components/dashboard/Header';
import { actionClass, fieldClass, Notice, Pagination, panelClass, secondaryClass } from '@/components/dashboard/AdminPage';
import { useAuth } from '@/context/AuthContext';
import { apiError, localDate, money, statusLabels } from '@/lib/admin';
import { getVietnamLocalDate } from '@/lib/date';
import api from '@/services/api';

type FinanceSummaryResponse = {
  period: { from: string; to: string; timezone: string };
  readOnly: boolean;
  hasEstimatedCost: boolean;
  hasDiscrepancy: boolean;
  deliveryRows: number;
  summary: {
    foodRevenue: number;
    shippingRevenue: number;
    cost: number;
    grossProfit: number;
    cashCollected: number;
    cashRefunded: number;
    netCash: number;
    recognizedDeliveryCount: number;
    recognizedOrderCount: number;
    estimatedCostDeliveryCount: number;
    estimatedCostItemCount: number;
    codDiscrepancyCount: number;
    codDiscrepancyAmount: number;
  };
  daily: Array<{
    date: string;
    foodRevenue: number;
    shippingRevenue: number;
    cost: number;
    grossProfit: number;
    cashCollected: number;
    cashRefunded: number;
    netCash: number;
    recognizedDeliveryCount: number;
    estimatedCostDeliveryCount: number;
  }>;
  byFood: Array<{
    foodId: string;
    name: string;
    quantity: number;
    revenue: number;
    cost: number;
    grossProfit: number;
    estimatedQuantity: number;
  }>;
  warnings: Array<{ orderId: string; deliveryId: string; code: string }>;
};

type DeliveryFinanceRow = {
  orderId: string;
  orderCode: string;
  deliveryId: string;
  deliveryDate: string;
  currentStatus: string;
  paymentMethod: string;
  expectedAmount: number;
  collectedAsOfEnd: number;
  refundedAsOfEnd: number;
  balanceAsOfEnd: number;
  codDifference: number;
  hasDiscrepancy: boolean;
  foodRevenue: number;
  shippingRevenue: number;
  cost: number;
  grossProfit: number;
  estimatedCost: boolean;
  recognitionStatus: string;
  customer: { username?: string; email?: string } | null;
};

type DeliveriesPageResponse = {
  items: DeliveryFinanceRow[];
  page: number;
  limit: number;
  total: number;
};

const recognitionLabels: Record<string, string> = {
  Recognized: 'Đã ghi nhận doanh thu',
  NotCompleted: 'Chưa giao xong',
  MissingCompletionTime: 'Thiếu giờ hoàn tất',
  CompletedAfterPeriod: 'Hoàn tất ngoài kỳ',
  AwaitingFullPayment: 'Chờ thu đủ COD'
};

function offsetDateVN(daysDelta: number) {
  const today = getVietnamLocalDate();
  const base = new Date(`${today}T00:00:00+07:00`);
  base.setTime(base.getTime() + daysDelta * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(base);
}

export default function Revenue() {
  const { user } = useAuth();
  const isManager = user?.role === 'Manager';
  const [from, setFrom] = useState(() => offsetDateVN(-29));
  const [to, setTo] = useState(() => offsetDateVN(0));
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [summaryData, setSummaryData] = useState<FinanceSummaryResponse | null>(null);
  const [deliveriesData, setDeliveriesData] = useState<DeliveriesPageResponse | null>(null);
  const [exportStatus, setExportStatus] = useState<{
    busy: boolean;
    message: string;
    error: string;
  }>({ busy: false, message: '', error: '' });

  const loadFinance = async (targetFrom = from, targetTo = to, targetPage = page) => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ from: targetFrom, to: targetTo });
      const [sumRes, delRes] = await Promise.all([
        api.get<{ result: FinanceSummaryResponse }>(`/workspace/finance/summary?${qs}`),
        api.get<{ result: DeliveriesPageResponse }>(`/workspace/finance/deliveries?${qs}&page=${targetPage}&limit=20`)
      ]);
      setSummaryData(sumRes.data.result);
      setDeliveriesData(delRes.data.result);
    } catch (err) {
      setError(apiError(err));
      setSummaryData(null);
      setDeliveriesData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFinance(from, to, page);
  }, [from, to, page]);

  const applyPreset = (daysBack: number) => {
    const nextFrom = offsetDateVN(-daysBack);
    const nextTo = offsetDateVN(0);
    setPage(1);
    setFrom(nextFrom);
    setTo(nextTo);
  };

  const exportExcel = async () => {
    if (exportStatus.busy) return;
    setExportStatus({ busy: true, message: 'Đang khởi tạo tệp báo cáo Excel (.xlsx)...', error: '' });
    try {
      const startRes = await api.post<{ result: { jobId: string; fileName: string } }>('/workspace/finance/export', {
        from,
        to
      });
      const { jobId, fileName } = startRes.data.result;

      let ready = false;
      for (let attempt = 0; attempt < 25; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const pollRes = await api.get<{
          result: { status: string; ready: boolean; error: string | null };
        }>(`/workspace/finance/export/${jobId}`);
        if (pollRes.data.result.status === 'Failed') {
          throw new Error(pollRes.data.result.error || 'Xuất Excel thất bại');
        }
        if (pollRes.data.result.ready) {
          ready = true;
          break;
        }
      }
      if (!ready) throw new Error('Quá thời gian chờ tạo tệp Excel. Vui lòng thử lại.');

      const downloadRes = await api.get<Blob>(`/workspace/finance/export/${jobId}/download`, {
        responseType: 'blob'
      });
      const url = URL.createObjectURL(new Blob([downloadRes.data]));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName || `fitbite-finance-${from}-to-${to}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setExportStatus({ busy: false, message: `Đã tải xuống báo cáo ${fileName}`, error: '' });
    } catch (err) {
      setExportStatus({ busy: false, message: '', error: apiError(err) });
    }
  };

  const s = summaryData?.summary;
  const isEmptyPeriod = Boolean(
    summaryData && s && s.recognizedDeliveryCount === 0 && s.cashCollected === 0 && (deliveriesData?.total ?? 0) === 0
  );

  const content = (
    <div className="space-y-6">
      {/* Header Controls & Export */}
      <section className={panelClass + ' space-y-4'}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 text-xs font-bold text-emerald-800">
              <ShieldCheck size={14} /> Chế độ chỉ đọc (Read-only) · Ghi nhận COD theo SRS v2.4
            </div>
            <h2 className="text-xl font-black text-gray-900">Báo cáo Doanh thu, Giá vốn & Đối soát COD (WF-25)</h2>
            <p className="text-xs text-gray-500">
              Doanh thu món ăn chỉ ghi nhận khi lượt giao đạt trạng thái Hoàn tất và đã thu đủ COD. Phí giao hàng được tách riêng.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isManager && (
              <Link className={secondaryClass + ' min-h-[44px]'} to="/workspace/manager">
                <ArrowLeft size={16} /> Quay lại Điều phối
              </Link>
            )}
            <Link className={secondaryClass + ' min-h-[44px]'} to="/dashboard/admin/finance/transactions">
              Sổ giao dịch
            </Link>
            <button
              type="button"
              onClick={() => void loadFinance(from, to, page)}
              disabled={loading}
              className={secondaryClass + ' min-h-[44px]'}
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Tải lại
            </button>
            <button
              type="button"
              onClick={exportExcel}
              disabled={exportStatus.busy || loading}
              className={actionClass + ' min-h-[44px]'}
            >
              {exportStatus.busy ? <Loader2 size={16} className="animate-spin" /> : <FileSpreadsheet size={16} />}
              {exportStatus.busy ? 'Đang xuất...' : 'Xuất Excel (.xlsx)'}
            </button>
          </div>
        </div>

        {/* Date Filter Bar */}
        <div className="flex flex-wrap items-end gap-3 pt-2 border-t border-gray-100">
          <label className="text-xs font-bold text-gray-600 space-y-1">
            Từ ngày
            <input
              type="date"
              aria-label="Từ ngày"
              value={from}
              max={to}
              onChange={(e) => {
                setPage(1);
                setFrom(e.target.value);
              }}
              className={fieldClass + ' !py-2 md:!w-44'}
            />
          </label>
          <label className="text-xs font-bold text-gray-600 space-y-1">
            Đến ngày
            <input
              type="date"
              aria-label="Đến ngày"
              value={to}
              min={from}
              onChange={(e) => {
                setPage(1);
                setTo(e.target.value);
              }}
              className={fieldClass + ' !py-2 md:!w-44'}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {[
              ['Hôm nay', 0],
              ['7 ngày qua', 6],
              ['30 ngày qua', 29]
            ].map(([label, delta]) => (
              <button
                key={String(label)}
                type="button"
                onClick={() => applyPreset(Number(delta))}
                className={secondaryClass + ' min-h-[40px] !py-1.5 text-xs'}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {exportStatus.message && (
          <Notice>
            <span className="inline-flex items-center gap-2 font-semibold">
              <Download size={15} /> {exportStatus.message}
            </span>
          </Notice>
        )}
        {(error || exportStatus.error) && <Notice error>{error || exportStatus.error}</Notice>}
      </section>

      {loading && (
        <div role="status" className="flex items-center justify-center gap-3 py-16 text-sm text-gray-500">
          <Loader2 className="animate-spin text-orange-500" size={24} /> Đang tổng hợp số liệu tài chính COD...
        </div>
      )}

      {!loading && summaryData && s && (
        <>
          {/* Alerts for Estimated Cost & Discrepancy */}
          {(summaryData.hasEstimatedCost || summaryData.hasDiscrepancy) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {summaryData.hasEstimatedCost && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 flex items-start gap-3">
                  <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Có dữ liệu dùng giá vốn ước tính</p>
                    <p className="mt-0.5">
                      {s.estimatedCostDeliveryCount} lượt giao ({s.estimatedCostItemCount} dòng món) chưa có giá vốn nhập tay lúc đặt nên hệ thống tạm ước tính bằng 60% giá bán.
                    </p>
                  </div>
                </div>
              )}
              {summaryData.hasDiscrepancy && (
                <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-xs text-red-900 flex items-start gap-3">
                  <AlertTriangle size={18} className="text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Cảnh báo chênh lệch thu hộ COD</p>
                    <p className="mt-0.5">
                      Có {s.codDiscrepancyCount} lượt giao phát sinh chênh lệch tiền COD (tổng giá trị lệch {money(s.codDiscrepancyAmount)}). Vui lòng kiểm tra đối soát ở Điều phối.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className={panelClass + ' space-y-2'}>
              <div className="flex items-center justify-between text-xs font-bold text-gray-400 uppercase">
                <span>Doanh thu món ăn</span>
                <Utensils size={16} className="text-emerald-600" />
              </div>
              <p className="text-2xl font-black text-gray-900">{money(s.foodRevenue)}</p>
              <p className="text-xs text-gray-500">
                Ghi nhận từ {s.recognizedDeliveryCount} lượt giao ({s.recognizedOrderCount} đơn)
              </p>
            </div>

            <div className={panelClass + ' space-y-2'}>
              <div className="flex items-center justify-between text-xs font-bold text-gray-400 uppercase">
                <span>Giá vốn món ăn (COGS)</span>
                <PackageCheck size={16} className="text-orange-600" />
              </div>
              <p className="text-2xl font-black text-gray-900">{money(s.cost)}</p>
              <p className="text-xs text-gray-500">
                {s.estimatedCostDeliveryCount > 0 ? (
                  <span className="inline-block rounded-md bg-amber-100 text-amber-800 px-2 py-0.5 font-semibold">
                    Ước tính một phần ({s.estimatedCostDeliveryCount} lượt)
                  </span>
                ) : (
                  'Tính theo giá vốn thực tế snapshot'
                )}
              </p>
            </div>

            <div className={panelClass + ' space-y-2'}>
              <div className="flex items-center justify-between text-xs font-bold text-gray-400 uppercase">
                <span>Lợi nhuận gộp món</span>
                <TrendingUp size={16} className="text-blue-600" />
              </div>
              <p className={'text-2xl font-black ' + (s.grossProfit >= 0 ? 'text-blue-700' : 'text-red-600')}>
                {money(s.grossProfit)}
              </p>
              <p className="text-xs text-gray-500">Doanh thu món trừ giá vốn món (chưa gồm ship)</p>
            </div>

            <div className={panelClass + ' space-y-2'}>
              <div className="flex items-center justify-between text-xs font-bold text-gray-400 uppercase">
                <span>Dòng tiền COD & Phí ship</span>
                <Wallet size={16} className="text-teal-600" />
              </div>
              <p className="text-2xl font-black text-teal-700">{money(s.netCash)}</p>
              <p className="text-xs text-gray-500">
                Thực thu {money(s.cashCollected)} · Hoàn {money(s.cashRefunded)} · <strong>Ship tách riêng: {money(s.shippingRevenue)}</strong>
              </p>
            </div>
          </div>

          {isEmptyPeriod && (
            <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center space-y-2">
              <p className="text-base font-bold text-gray-700">Chưa phát sinh doanh thu COD ghi nhận trong khoảng thời gian này</p>
              <p className="text-sm text-gray-500">
                Tất cả chỉ số đều đang bằng 0 đ. Hãy thử mở rộng khoảng ngày hoặc kiểm tra các đơn đang chờ xác nhận/giao ở Điều phối.
              </p>
            </div>
          )}

          {/* Daily Chart */}
          <section className={panelClass + ' space-y-4'}>
            <h3 className="text-lg font-black text-gray-900">Biểu đồ Doanh thu, Giá vốn & Lợi nhuận theo ngày</h3>
            <div className="w-full h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={summaryData.daily} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`} />
                  <Tooltip formatter={(value: number) => money(Number(value))} />
                  <Legend />
                  <Bar dataKey="foodRevenue" name="Doanh thu món" fill="#10b981" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="cost" name="Giá vốn (COGS)" fill="#f97316" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="grossProfit" name="Lợi nhuận gộp" fill="#2563eb" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Breakdown by Food */}
          <section className={panelClass + ' space-y-4'}>
            <h3 className="text-lg font-black text-gray-900">Hiệu quả tài chính theo món ăn</h3>
            {summaryData.byFood.length === 0 ? (
              <p className="text-sm text-gray-500">Chưa có món ăn nào được ghi nhận doanh thu trong kỳ.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-left text-sm">
                  <thead className="text-xs uppercase text-gray-400 border-b border-gray-100">
                    <tr>
                      <th className="p-3">Món ăn</th>
                      <th className="p-3">Số lượng</th>
                      <th className="p-3">Doanh thu món</th>
                      <th className="p-3">Giá vốn</th>
                      <th className="p-3">Lợi nhuận gộp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {summaryData.byFood.map((item) => (
                      <tr key={item.foodId}>
                        <td className="p-3 font-bold text-gray-900">
                          {item.name}
                          {item.estimatedQuantity > 0 && (
                            <span className="ml-2 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                              Ước tính {item.estimatedQuantity} phần
                            </span>
                          )}
                        </td>
                        <td className="p-3">{item.quantity}</td>
                        <td className="p-3 font-semibold">{money(item.revenue)}</td>
                        <td className="p-3 text-gray-600">{money(item.cost)}</td>
                        <td className="p-3 font-black text-blue-700">{money(item.grossProfit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Strictly Read-Only Delivery COD Reconciliation Table */}
          <section className={panelClass + ' space-y-4'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-lg font-black text-gray-900">Bảng đối soát đơn hàng COD (Chỉ đọc)</h3>
              <span className="text-xs font-semibold text-gray-500">
                Tổng cộng {deliveriesData?.total ?? 0} lượt giao trong kỳ
              </span>
            </div>
            {!deliveriesData?.items.length ? (
              <p className="text-sm text-gray-500">Không có lượt giao COD nào trong khoảng thời gian đã chọn.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] text-left text-xs">
                  <thead className="uppercase text-gray-400 border-b border-gray-100">
                    <tr>
                      <th className="p-3">Mã đơn</th>
                      <th className="p-3">Ngày giao</th>
                      <th className="p-3">Khách hàng</th>
                      <th className="p-3">Trạng thái</th>
                      <th className="p-3">Phải thu</th>
                      <th className="p-3">Thực thu COD</th>
                      <th className="p-3">Chênh lệch</th>
                      <th className="p-3">DT Món / Ship</th>
                      <th className="p-3">Giá vốn / LN</th>
                      <th className="p-3">Ghi nhận</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {deliveriesData.items.map((row) => (
                      <tr key={`${row.orderId}-${row.deliveryId}`} className="hover:bg-gray-50/70">
                        <td className="p-3 font-mono font-bold text-gray-800">{row.orderCode}</td>
                        <td className="p-3">{localDate(row.deliveryDate)}</td>
                        <td className="p-3">{row.customer?.username || row.customer?.email || row.orderId.slice(-6)}</td>
                        <td className="p-3 font-semibold">{statusLabels[row.currentStatus] || row.currentStatus}</td>
                        <td className="p-3 font-semibold">{money(row.expectedAmount)}</td>
                        <td className="p-3 font-bold text-emerald-700">{money(row.collectedAsOfEnd)}</td>
                        <td className="p-3">
                          {row.hasDiscrepancy ? (
                            <span className="rounded-md bg-red-50 text-red-700 border border-red-200 px-2 py-0.5 font-bold">
                              {money(row.codDifference || row.balanceAsOfEnd)}
                            </span>
                          ) : (
                            <span className="text-gray-400">0 đ</span>
                          )}
                        </td>
                        <td className="p-3">
                          <div>{money(row.foodRevenue)}</div>
                          <div className="text-[11px] text-gray-400">Ship: {money(row.shippingRevenue)}</div>
                        </td>
                        <td className="p-3">
                          <div>
                            {money(row.cost)}
                            {row.estimatedCost && (
                              <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                Ước tính
                              </span>
                            )}
                          </div>
                          <div className="font-bold text-blue-700">LN: {money(row.grossProfit)}</div>
                        </td>
                        <td className="p-3">{recognitionLabels[row.recognitionStatus] || row.recognitionStatus}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {deliveriesData && (
              <Pagination page={page} total={deliveriesData.total} limit={20} onPage={setPage} busy={loading} />
            )}
          </section>
        </>
      )}
    </div>
  );

  if (isManager) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <Header title="Báo cáo tài chính COD (WF-25)" userRole="Quản lý vận hành" hideSearch />
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-8">{content}</main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen role-page-shell">
      <Sidebar role="admin" />
      <div className="flex-1 flex flex-col min-w-0">
        <Header title="Báo cáo tài chính COD (WF-25)" userRole="Quản trị viên" hideSearch />
        <main className="p-4 sm:p-8 space-y-6 min-w-0">{content}</main>
      </div>
    </div>
  );
}
