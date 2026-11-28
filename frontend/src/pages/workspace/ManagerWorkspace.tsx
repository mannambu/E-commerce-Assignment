import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ClipboardList,
  Utensils,
  Truck,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Search,
  BarChart3,
  Coins,
  X
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import Sidebar from '@/components/dashboard/Sidebar';
import Header from '@/components/dashboard/Header';
import { apiError, localDate, money, statusLabels } from '@/lib/admin';
import api from '@/services/api';

type StaffOption = { _id: string; username: string; email: string; role: string };

type WorkspaceDelivery = {
  orderId: string;
  orderCode: string;
  deliveryId: string;
  date: string;
  status: string;
  packageType: string;
  version: number;
  hasFailedDeliveries?: boolean;
  paymentMethod?: string;
  codExpectedAmount?: number;
  deliveryResult?: {
    status: string;
    reason?: string;
    codCollectedAmount?: number;
    codExpectedAmount?: number;
    codDifference?: number;
    evidenceUrls?: string[];
  };
  kitchenStaffIds?: string[];
  assignedShipperId?: string;
  codSettlement?: {
    expectedAmount?: number;
    collectedAmount?: number;
    refundedAmount?: number;
    pendingRefundAmount?: number;
    balance?: number;
    status?: string;
  };
  items: Array<{ name: string; quantity: number; mealSlot?: string }>;
  deliveryAddress?: string;
};

type CancellationRequestItem = {
  orderId: string;
  orderCode: string;
  orderStatus: string;
  version: number;
  request: {
    _id: string;
    scope: string;
    reason: string;
    requestedAt: string;
    deliveryIds?: string[];
  };
};

type ManagerModal =
  | { kind: 'rejectOrder'; task: WorkspaceDelivery }
  | { kind: 'assignKitchen'; task: WorkspaceDelivery }
  | { kind: 'assignShipper'; task: WorkspaceDelivery }
  | { kind: 'resolveFailure'; task: WorkspaceDelivery }
  | {
      kind: 'reconcileCod';
      task: WorkspaceDelivery;
      detail: {
        version: number;
        balance: number;
        collectedAmount: number;
        expectedAmount: number;
        pendingRefundAmount: number;
      };
    }
  | { kind: 'cancelDecision'; req: CancellationRequestItem; action: 'Approve' | 'Reject' }
  | null;

const statusPillClass = (status: string) => {
  switch (status) {
    case 'Completed':
      return 'bg-emerald-50 text-emerald-700 border border-emerald-200';
    case 'Delivering':
      return 'bg-blue-50 text-blue-700 border border-blue-200';
    case 'Cooking':
    case 'Ready':
      return 'bg-amber-50 text-amber-800 border border-amber-200';
    case 'Confirmed':
      return 'bg-teal-50 text-teal-800 border border-teal-200';
    case 'Failed':
    case 'Rejected':
    case 'Cancelled':
      return 'bg-red-50 text-red-700 border border-red-200';
    default:
      return 'bg-slate-100 text-slate-700 border border-slate-200';
  }
};

export default function ManagerWorkspace() {
  const [tab, setTab] = useState<'orders' | 'issues' | 'cancellations'>('orders');
  const [orders, setOrders] = useState<WorkspaceDelivery[]>([]);
  const [issues, setIssues] = useState<WorkspaceDelivery[]>([]);
  const [cancellations, setCancellations] = useState<CancellationRequestItem[]>([]);
  const [kitchenStaff, setKitchenStaff] = useState<StaffOption[]>([]);
  const [deliveryStaff, setDeliveryStaff] = useState<StaffOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [modal, setModal] = useState<ManagerModal>(null);
  const [reason, setReason] = useState('');
  const [selectedKitchenIds, setSelectedKitchenIds] = useState<string[]>([]);
  const [selectedShipperId, setSelectedShipperId] = useState('');
  const [failureAction, setFailureAction] = useState<'Retry' | 'Cancel'>('Retry');
  const [codAction, setCodAction] = useState<'Collect' | 'Refund'>('Collect');
  const [codAmount, setCodAmount] = useState('');
  const [codReference, setCodReference] = useState('');

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [ordersRes, kitchenRes, deliveryRes, issuesRes, cancelRes] = await Promise.all([
        api.get<{ result: WorkspaceDelivery[] }>('/workspace/orders?page=1&limit=100'),
        api.get<{ result: StaffOption[] }>('/workspace/staff?role=Kitchen%20Staff&limit=100'),
        api.get<{ result: StaffOption[] }>('/workspace/staff?role=Delivery%20Staff&limit=100'),
        api.get<{ result: { items?: WorkspaceDelivery[] } }>('/workspace/cod-issues?kind=All&limit=50'),
        api.get<{ result: { items?: CancellationRequestItem[] } }>('/workspace/cancellation-requests?limit=50')
      ]);
      setOrders(ordersRes.data?.result || []);
      setKitchenStaff(kitchenRes.data?.result || []);
      setDeliveryStaff(deliveryRes.data?.result || []);
      setIssues(issuesRes.data?.result?.items || []);
      setCancellations(cancelRes.data?.result?.items || []);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const confirmOrder = async (task: WorkspaceDelivery) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api.patch(`/orders/${task.orderId}/decision`, {
        status: 'Confirmed',
        version: task.version
      });
      setSuccess(`Đã xác nhận đơn ${task.orderCode}. Có thể phân công Bếp và Shipper ngay.`);
      await loadAll();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const openRejectModal = (task: WorkspaceDelivery) => {
    setReason('');
    setModal({ kind: 'rejectOrder', task });
  };

  const openKitchenModal = (task: WorkspaceDelivery) => {
    setSelectedKitchenIds((task.kitchenStaffIds || []).map(String));
    setReason('Phân công bếp chuẩn bị suất giao');
    setModal({ kind: 'assignKitchen', task });
  };

  const openShipperModal = (task: WorkspaceDelivery) => {
    setSelectedShipperId(task.assignedShipperId ? String(task.assignedShipperId) : deliveryStaff[0]?._id || '');
    setReason('Phân công shipper giao đơn');
    setModal({ kind: 'assignShipper', task });
  };

  const openFailureModal = (task: WorkspaceDelivery) => {
    setFailureAction('Retry');
    setReason('');
    setModal({ kind: 'resolveFailure', task });
  };

  const openReconcileModal = async (task: WorkspaceDelivery) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.get<{
        result: {
          version: number;
          balance: number;
          collectedAmount: number;
          expectedAmount: number;
          pendingRefundAmount: number;
        };
      }>(`/orders/${task.orderId}/deliveries/${task.deliveryId}/cod-reconciliation`);
      const detail = res.data.result;
      const defaultAction = detail.balance < 0 || detail.pendingRefundAmount > 0 ? 'Refund' : 'Collect';
      setCodAction(defaultAction);
      setCodAmount(
        String(
          defaultAction === 'Refund'
            ? Math.max(detail.pendingRefundAmount, Math.abs(detail.balance))
            : Math.max(0, detail.balance)
        )
      );
      setCodReference(`COD-${task.orderCode}-${Date.now().toString().slice(-6)}`);
      setReason('Đối soát công nợ COD ngày giao');
      setModal({ kind: 'reconcileCod', task, detail });
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const submitModal = async (event: FormEvent) => {
    event.preventDefault();
    if (!modal || busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      if (modal.kind === 'rejectOrder') {
        await api.patch(`/orders/${modal.task.orderId}/decision`, {
          status: 'Rejected',
          version: modal.task.version,
          reason: reason.trim()
        });
        setSuccess(`Đã từ chối đơn ${modal.task.orderCode} và hoàn trả tồn kho.`);
      } else if (modal.kind === 'assignKitchen') {
        await api.patch(`/orders/${modal.task.orderId}/deliveries/${modal.task.deliveryId}/kitchen-assignment`, {
          kitchenStaffIds: selectedKitchenIds,
          version: modal.task.version,
          reason: reason.trim()
        });
        setSuccess(`Đã phân công Bếp cho đơn ${modal.task.orderCode} (${localDate(modal.task.date)}).`);
      } else if (modal.kind === 'assignShipper') {
        await api.patch(`/orders/${modal.task.orderId}/deliveries/${modal.task.deliveryId}/shipper-assignment`, {
          assignedShipperId: selectedShipperId,
          version: modal.task.version,
          reason: reason.trim()
        });
        setSuccess(`Đã gán Shipper cho đơn ${modal.task.orderCode} (${localDate(modal.task.date)}).`);
      } else if (modal.kind === 'resolveFailure') {
        await api.patch(`/orders/${modal.task.orderId}/deliveries/${modal.task.deliveryId}/failure-resolution`, {
          action: failureAction,
          version: modal.task.version,
          reason: reason.trim()
        });
        setSuccess(
          failureAction === 'Retry'
            ? `Đã chuyển lượt giao ${modal.task.orderCode} sang trạng thái Sẵn sàng giao lại.`
            : `Đã hủy lượt giao thất bại của đơn ${modal.task.orderCode}.`
        );
      } else if (modal.kind === 'reconcileCod') {
        await api.post(`/orders/${modal.task.orderId}/deliveries/${modal.task.deliveryId}/cod-reconciliation`, {
          action: codAction,
          amount: Number(codAmount),
          reference: codReference.trim(),
          reason: reason.trim(),
          version: modal.detail.version
        });
        setSuccess(`Đã đối soát COD cho đơn ${modal.task.orderCode}.`);
      } else if (modal.kind === 'cancelDecision') {
        await api.patch(`/orders/${modal.req.orderId}/cancellation-requests/${modal.req.request._id}`, {
          action: modal.action,
          version: modal.req.version,
          reason: reason.trim()
        });
        setSuccess(
          modal.action === 'Approve'
            ? `Đã duyệt yêu cầu hủy cho đơn ${modal.req.orderCode}.`
            : `Đã từ chối yêu cầu hủy cho đơn ${modal.req.orderCode}.`
        );
      }
      setModal(null);
      await loadAll();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const staffNameMap = new Map([...kitchenStaff, ...deliveryStaff].map((s) => [String(s._id), s.username]));

  const filteredOrders = orders.filter((o) => {
    const matchesStatus = filterStatus === 'all' || o.status === filterStatus;
    const q = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !q ||
      o.orderCode?.toLowerCase().includes(q) ||
      o.orderId?.toLowerCase().includes(q) ||
      o.deliveryAddress?.toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const needsCodReconcile = (o: WorkspaceDelivery) =>
    o.paymentMethod === 'COD' &&
    ((o.codSettlement?.balance ?? 0) !== 0 ||
      (o.codSettlement?.pendingRefundAmount ?? 0) > 0 ||
      (o.deliveryResult?.codDifference ?? 0) !== 0);

  return (
    <div className="flex h-screen bg-[#faf8f5] relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 w-full h-full z-0 overflow-hidden">
        <svg className="w-full h-full" viewBox="0 0 1440 900" fill="none" preserveAspectRatio="none">
          <defs>
            <linearGradient id="mgr-wave-purple" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#c084fc" />
              <stop offset="100%" stopColor="#7e22ce" />
            </linearGradient>
          </defs>
          <path d="M800,-100 C1100,50 1550,150 1550,400 C1300,450 950,250 800,-100 Z" fill="url(#mgr-wave-purple)" className="opacity-15 blur-3xl" />
        </svg>
      </div>

      <Sidebar role="manager" />

      <div className="flex-1 flex flex-col min-w-0 z-10 h-screen overflow-hidden">
        <Header title="Điều phối vận hành (WF-24A)" userRole="Quản lý Vận hành" hideSearch={true} />

        <main className="flex-1 p-4 sm:p-8 space-y-6 overflow-y-auto min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              to="/workspace/finance"
              className="inline-flex items-center gap-1.5 rounded-xl bg-purple-600 px-3.5 py-2 text-xs sm:text-sm font-bold text-white hover:bg-purple-700 min-h-[44px]"
            >
              <BarChart3 size={16} /> Báo cáo tài chính
            </Link>
            <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading || busy} className="min-h-[44px]">
              <RefreshCw size={16} className={`mr-1 ${loading ? 'animate-spin' : ''}`} /> Làm mới
            </Button>
          </div>

          {error && (
            <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-medium text-red-800">
              {error}
            </div>
          )}
          {success && (
            <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-800">
              {success}
            </div>
          )}

          {/* Section Switch Tabs */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setTab('orders')}
              className={`px-4 py-2.5 rounded-xl text-sm font-bold min-h-[44px] ${tab === 'orders' ? 'bg-purple-600 text-white shadow-sm' : 'bg-white border border-slate-200 text-slate-700'}`}
            >
              Đơn & Điều phối ({orders.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('issues')}
              className={`px-4 py-2.5 rounded-xl text-sm font-bold min-h-[44px] ${tab === 'issues' ? 'bg-purple-600 text-white shadow-sm' : 'bg-white border border-slate-200 text-slate-700'}`}
            >
              Sự cố giao & Lệch COD ({issues.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('cancellations')}
              className={`px-4 py-2.5 rounded-xl text-sm font-bold min-h-[44px] ${tab === 'cancellations' ? 'bg-purple-600 text-white shadow-sm' : 'bg-white border border-slate-200 text-slate-700'}`}
            >
              Yêu cầu hủy ({cancellations.length})
            </button>
          </div>

          {tab === 'orders' && (
            <>
              <div className="flex flex-col sm:flex-row gap-4 justify-between items-stretch sm:items-center bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <div className="flex items-center gap-2 overflow-x-auto pb-2 sm:pb-0">
                  {['all', 'Pending', 'Confirmed', 'Cooking', 'Ready', 'Delivering', 'Failed', 'Completed', 'Cancelled', 'Rejected'].map((st) => (
                    <button
                      key={st}
                      onClick={() => setFilterStatus(st)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all min-h-[38px] ${
                        filterStatus === st
                          ? 'bg-purple-600 text-white shadow-sm'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {st === 'all' ? 'Tất cả' : statusLabels[st] || st}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                  <input
                    type="text"
                    aria-label="Tìm theo mã đơn hoặc địa chỉ"
                    placeholder="Tìm theo mã đơn hoặc địa chỉ..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="pl-9 pr-4 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 w-full sm:w-64"
                  />
                </div>
              </div>

              {loading ? (
                <div className="py-20 text-center text-slate-400">
                  <RefreshCw className="animate-spin mx-auto text-teal-600 mb-2" size={32} />
                  <p className="text-sm">Đang tải danh sách đơn vận hành...</p>
                </div>
              ) : filteredOrders.length === 0 ? (
                <div className="py-20 text-center bg-white rounded-3xl border border-slate-200 shadow-sm space-y-3">
                  <ClipboardList className="mx-auto text-slate-300" size={48} />
                  <h3 className="text-lg font-bold text-slate-800">Không có đơn hàng nào</h3>
                  <p className="text-xs text-slate-400">Không tìm thấy lượt giao phù hợp với bộ lọc hiện tại.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                  {filteredOrders.map((order) => (
                    <div
                      key={`${order.orderId}-${order.deliveryId}`}
                      className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between space-y-4"
                    >
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="font-mono text-xs font-black text-slate-800">{order.orderCode}</span>
                            <p className="text-[11px] text-slate-400">
                              Ngày giao: {localDate(order.date)} · v{order.version}
                            </p>
                          </div>
                          <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${statusPillClass(order.status)}`}>
                            {statusLabels[order.status] || order.status}
                          </span>
                        </div>

                        <ul className="text-xs text-slate-700 divide-y divide-slate-100 border border-slate-100 rounded-xl px-3">
                          {order.items.map((it, idx) => (
                            <li key={idx} className="py-1.5 flex justify-between gap-2">
                              <span>{it.name}</span>
                              <strong>×{it.quantity}</strong>
                            </li>
                          ))}
                        </ul>

                        <div className="space-y-1 text-xs">
                          <p className="text-slate-400 font-bold uppercase">Địa chỉ giao:</p>
                          <p className="text-slate-700 font-medium line-clamp-2">{order.deliveryAddress || 'Chưa có địa chỉ'}</p>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-xl p-2.5">
                          <div>
                            <span className="text-slate-400 block">Bếp phụ trách:</span>
                            <span className="font-bold text-slate-700">
                              {order.kitchenStaffIds?.length
                                ? order.kitchenStaffIds.map((id) => staffNameMap.get(String(id)) || String(id).slice(-5)).join(', ')
                                : 'Chưa gán'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 block">Shipper:</span>
                            <span className="font-bold text-slate-700">
                              {order.assignedShipperId
                                ? staffNameMap.get(String(order.assignedShipperId)) || String(order.assignedShipperId).slice(-5)
                                : 'Chưa gán'}
                            </span>
                          </div>
                        </div>

                        {(order.codExpectedAmount ?? 0) > 0 && (
                          <div className="p-2.5 bg-amber-50 border border-amber-200/70 rounded-xl text-xs font-bold text-amber-900 flex justify-between items-center">
                            <span>Thu hộ COD:</span>
                            <span className="font-mono text-sm">{money(order.codExpectedAmount || 0)}</span>
                          </div>
                        )}

                        {order.status === 'Failed' && order.deliveryResult?.reason && (
                          <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800">
                            <strong>Lý do thất bại:</strong> {order.deliveryResult.reason}
                          </div>
                        )}
                      </div>

                      {/* Operational Action Buttons */}
                      <div className="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
                        {order.status === 'Pending' && (
                          <>
                            <Button size="sm" onClick={() => void confirmOrder(order)} disabled={busy} className="bg-teal-600 hover:bg-teal-700 text-white min-h-[40px]">
                              <CheckCircle2 size={14} className="mr-1" /> Xác nhận đơn
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => openRejectModal(order)} disabled={busy} className="text-red-600 border-red-200 hover:bg-red-50 min-h-[40px]">
                              <XCircle size={14} className="mr-1" /> Từ chối
                            </Button>
                          </>
                        )}

                        {['Confirmed', 'Cooking'].includes(order.status) && (
                          <Button size="sm" variant="outline" onClick={() => openKitchenModal(order)} disabled={busy} className="min-h-[40px]">
                            <Utensils size={14} className="mr-1" /> Gán Bếp
                          </Button>
                        )}

                        {['Confirmed', 'Cooking', 'Ready'].includes(order.status) && (
                          <Button size="sm" variant="outline" onClick={() => openShipperModal(order)} disabled={busy} className="min-h-[40px]">
                            <Truck size={14} className="mr-1" /> Gán Shipper
                          </Button>
                        )}

                        {order.status === 'Failed' && (
                          <Button size="sm" onClick={() => openFailureModal(order)} disabled={busy} className="bg-amber-600 hover:bg-amber-700 text-white min-h-[40px]">
                            <AlertTriangle size={14} className="mr-1" /> Xử lý thất bại
                          </Button>
                        )}

                        {needsCodReconcile(order) && (
                          <Button size="sm" onClick={() => void openReconcileModal(order)} disabled={busy} className="bg-blue-600 hover:bg-blue-700 text-white min-h-[40px]">
                            <Coins size={14} className="mr-1" /> Đối soát COD
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'issues' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
              <h2 className="text-lg font-black text-slate-900">Danh sách giao thất bại & chênh lệch COD</h2>
              {issues.length === 0 ? (
                <p className="text-sm text-slate-500">Hiện không có sự cố giao hàng hoặc chênh lệch COD nào cần xử lý.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {issues.map((issue) => (
                    <div key={`${issue.orderId}-${issue.deliveryId}`} className="py-4 flex flex-wrap items-center justify-between gap-4">
                      <div className="space-y-1 text-sm">
                        <p className="font-bold text-slate-900">
                          {issue.orderCode} · Ngày {localDate(issue.date)} ·{' '}
                          <span className={`px-2 py-0.5 rounded-full text-xs ${statusPillClass(issue.status)}`}>
                            {statusLabels[issue.status] || issue.status}
                          </span>
                        </p>
                        {issue.deliveryResult?.reason && <p className="text-xs text-red-700">Lý do: {issue.deliveryResult.reason}</p>}
                        {issue.codSettlement && (
                          <p className="text-xs text-slate-600">
                            Dự kiến: {money(issue.codSettlement.expectedAmount || 0)} · Đã thu: {money(issue.codSettlement.collectedAmount || 0)} · Chênh lệch/Còn: {money(issue.codSettlement.balance || 0)}
                          </p>
                        )}
                      </div>
                      <div className="flex gap-2">
                        {issue.status === 'Failed' && (
                          <Button size="sm" onClick={() => openFailureModal(issue)} disabled={busy} className="bg-amber-600 text-white min-h-[40px]">
                            Xử lý thất bại
                          </Button>
                        )}
                        {issue.codSettlement && ((issue.codSettlement.balance || 0) !== 0 || (issue.codSettlement.pendingRefundAmount || 0) > 0) && (
                          <Button size="sm" onClick={() => void openReconcileModal(issue)} disabled={busy} className="bg-blue-600 text-white min-h-[40px]">
                            Đối soát COD
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'cancellations' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
              <h2 className="text-lg font-black text-slate-900">Yêu cầu hủy đơn COD đang chờ duyệt</h2>
              {cancellations.length === 0 ? (
                <p className="text-sm text-slate-500">Không có yêu cầu hủy nào đang chờ xử lý.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {cancellations.map((req) => (
                    <div key={req.request._id} className="py-4 flex flex-wrap items-center justify-between gap-4">
                      <div className="space-y-1 text-sm">
                        <p className="font-bold text-slate-900">
                          {req.orderCode} · Phạm vi: {req.request.scope} · v{req.version}
                        </p>
                        <p className="text-xs text-slate-600">Lý do khách hàng: {req.request.reason}</p>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={() => {
                            setReason('Đồng ý duyệt yêu cầu hủy');
                            setModal({ kind: 'cancelDecision', req, action: 'Approve' });
                          }}
                          className="bg-teal-600 text-white min-h-[40px]"
                        >
                          Duyệt hủy
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setReason('');
                            setModal({ kind: 'cancelDecision', req, action: 'Reject' });
                          }}
                          className="text-red-600 border-red-200 min-h-[40px]"
                        >
                          Từ chối hủy
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Operational Modal */}
      {modal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-lg font-black text-slate-900">
                {modal.kind === 'rejectOrder' && `Từ chối đơn ${modal.task.orderCode}`}
                {modal.kind === 'assignKitchen' && `Phân công Bếp · ${modal.task.orderCode}`}
                {modal.kind === 'assignShipper' && `Gán Shipper · ${modal.task.orderCode}`}
                {modal.kind === 'resolveFailure' && `Xử lý giao thất bại · ${modal.task.orderCode}`}
                {modal.kind === 'reconcileCod' && `Đối soát COD · ${modal.task.orderCode}`}
                {modal.kind === 'cancelDecision' &&
                  `${modal.action === 'Approve' ? 'Duyệt' : 'Từ chối'} yêu cầu hủy · ${modal.req.orderCode}`}
              </h3>
              <button
                type="button"
                aria-label="Đóng hộp thoại"
                onClick={() => setModal(null)}
                className="p-2 rounded-full hover:bg-slate-100 min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={submitModal} className="space-y-4 text-sm">
              {modal.kind === 'assignKitchen' && (
                <div className="space-y-2">
                  <p className="font-bold text-slate-700">Chọn nhân viên Bếp (tối thiểu 1):</p>
                  {kitchenStaff.length === 0 ? (
                    <p className="text-xs text-red-600">Chưa có tài khoản Kitchen Staff đang hoạt động.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto border border-slate-200 rounded-xl p-3">
                      {kitchenStaff.map((staff) => (
                        <label key={staff._id} className="flex items-center gap-2 cursor-pointer py-1">
                          <input
                            type="checkbox"
                            checked={selectedKitchenIds.includes(staff._id)}
                            onChange={(e) =>
                              setSelectedKitchenIds((prev) =>
                                e.target.checked ? [...prev, staff._id] : prev.filter((id) => id !== staff._id)
                              )
                            }
                          />
                          <span>{staff.username} ({staff.email})</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {modal.kind === 'assignShipper' && (
                <label className="block space-y-1 font-bold text-slate-700">
                  Chọn nhân viên Giao hàng:
                  <select
                    required
                    value={selectedShipperId}
                    onChange={(e) => setSelectedShipperId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-normal"
                  >
                    <option value="">-- Chọn Shipper --</option>
                    {deliveryStaff.map((staff) => (
                      <option key={staff._id} value={staff._id}>
                        {staff.username} ({staff.email})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {modal.kind === 'resolveFailure' && (
                <div className="space-y-2">
                  <p className="font-bold text-slate-700">Phương án xử lý:</p>
                  <div className="flex gap-3">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" checked={failureAction === 'Retry'} onChange={() => setFailureAction('Retry')} />
                      <span>Giao lại (chuyển Ready)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" checked={failureAction === 'Cancel'} onChange={() => setFailureAction('Cancel')} />
                      <span>Hủy ngày giao & nhả/đóng</span>
                    </label>
                  </div>
                </div>
              )}

              {modal.kind === 'reconcileCod' && (
                <div className="space-y-3">
                  <div className="rounded-xl bg-slate-50 p-3 text-xs space-y-1">
                    <p>Phải thu: <strong>{money(modal.detail.expectedAmount)}</strong></p>
                    <p>Đã thu: <strong>{money(modal.detail.collectedAmount)}</strong></p>
                    <p>Chênh lệch cần xử lý: <strong>{money(modal.detail.balance)}</strong></p>
                  </div>
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 font-semibold cursor-pointer">
                      <input type="radio" checked={codAction === 'Collect'} onChange={() => setCodAction('Collect')} />
                      <span>Thu bổ sung</span>
                    </label>
                    <label className="flex items-center gap-2 font-semibold cursor-pointer">
                      <input type="radio" checked={codAction === 'Refund'} onChange={() => setCodAction('Refund')} />
                      <span>Hoàn tiền thừa</span>
                    </label>
                  </div>
                  <label className="block space-y-1 font-bold text-slate-700">
                    Số tiền (VND)
                    <input
                      type="number"
                      min={1}
                      step={1}
                      required
                      value={codAmount}
                      onChange={(e) => setCodAmount(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="block space-y-1 font-bold text-slate-700">
                    Mã tham chiếu giao dịch
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={codReference}
                      onChange={(e) => setCodReference(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-normal"
                    />
                  </label>
                </div>
              )}

              <label className="block space-y-1 font-bold text-slate-700">
                Lý do / Ghi chú kiểm toán
                <textarea
                  required
                  maxLength={500}
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Nhập lý do chi tiết (bắt buộc)..."
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-normal"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" disabled={busy} onClick={() => setModal(null)} className="min-h-[44px]">
                  Đóng
                </Button>
                <Button
                  type="submit"
                  disabled={busy || (modal.kind === 'assignKitchen' && selectedKitchenIds.length === 0)}
                  className="bg-teal-600 hover:bg-teal-700 text-white min-h-[44px]"
                >
                  {busy ? 'Đang xử lý...' : 'Xác nhận lưu'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
