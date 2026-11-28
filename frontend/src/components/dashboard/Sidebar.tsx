import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, Utensils, ClipboardList,
  LogOut, ShoppingBag, BarChart3, Users as UserIcon, Settings, Receipt, Truck,
  TrendingUp, X, Menu
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { useEffect, useState } from 'react';
import { waitForSessionRefresh } from '@/services/api';
import { apiError } from '@/lib/admin';

interface SidebarProps {
  role?: 'admin' | 'user' | 'Admin' | 'Customer' | 'kitchen' | 'delivery' | 'manager' | 'Kitchen Staff' | 'Delivery Staff' | 'Manager' | string;
}

export default function Sidebar({ role }: SidebarProps) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const toggle = () => setMobileOpen((prev) => !prev);
    window.addEventListener('fitbite-toggle-sidebar', toggle);
    return () => window.removeEventListener('fitbite-toggle-sidebar', toggle);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    setLogoutError('');
    try {
      // AuthContext revokes the session and clears local authentication state.
      await waitForSessionRefresh();
      await logout();
      navigate('/login', { replace: true });
    } catch (error) {
      if ((error as { response?: { status?: number } }).response?.status === 401) {
        await logout();
        navigate('/login', { replace: true });
      }
      else setLogoutError(apiError(error));
    } finally { 
      setIsLoggingOut(false); 
    }
  };

  // 1. Định nghĩa menu cho Khách hàng
  const customerLinks = [
    { icon: LayoutDashboard, label: 'Tổng quan', path: '/dashboard/user' },
    { icon: Utensils, label: 'Gợi ý thực đơn', path: '/dashboard/menu' },
    { icon: ClipboardList, label: 'Nhật ký & Theo dõi', path: '/dashboard/diary' },
    { icon: UserIcon, label: 'Hồ sơ & Địa chỉ', path: '/dashboard/profile' },
  ];

  // 2. Định nghĩa menu cho Bếp
  const kitchenLinks = [
    { icon: Utensils, label: 'Khu vực Chế biến Bếp', path: '/workspace/kitchen' },
  ];

  // 3. Định nghĩa menu cho Nhân viên Giao hàng
  const deliveryLinks = [
    { icon: Truck, label: 'Khu vực Giao hàng', path: '/workspace/delivery' },
  ];

  // 4. Định nghĩa menu cho Quản lý / Điều phối Vận hành
  const managerLinks = [
    { icon: ClipboardList, label: 'Điều phối vận hành', path: '/workspace/manager' },
    { icon: Receipt, label: 'Sổ giao dịch COD', path: '/workspace/transactions' },
  ];

  // 5. Định nghĩa menu cho Admin
  const adminLinks = [
    { icon: UserIcon, label: 'Quản lý người dùng', path: '/dashboard/admin/users' },
    { icon: LayoutDashboard, label: 'Quản trị hệ thống', path: '/dashboard/admin' },
    { icon: Utensils, label: 'Quản lý thực đơn', path: '/dashboard/admin/menu' },
    { icon: ShoppingBag, label: 'Giám sát đơn hàng', path: '/dashboard/admin/orders' },
    { icon: BarChart3, label: 'Thống kê vận hành', path: '/dashboard/admin/analytics' },
    { icon: TrendingUp, label: 'Báo cáo tài chính', path: '/dashboard/admin/finance/revenue' },
    { icon: Receipt, label: 'Sổ giao dịch', path: '/dashboard/admin/finance/transactions' },
    { icon: ClipboardList, label: 'Nhật ký thực phẩm', path: '/dashboard/admin/food-diary' },
    { icon: Settings, label: 'Giờ chốt bếp', path: '/dashboard/admin/settings' },
  ];

  // Xác định Role hoạt động dựa trên prop truyền vào hoặc thông tin user đăng nhập
  const effectiveRole = (role || user?.role || '').toLowerCase();

  let activeLinks = customerLinks;
  if (effectiveRole.includes('admin')) {
    activeLinks = adminLinks;
  } else if (effectiveRole.includes('kitchen')) {
    activeLinks = kitchenLinks;
  } else if (effectiveRole.includes('delivery') || effectiveRole.includes('shipper')) {
    activeLinks = deliveryLinks;
  } else if (effectiveRole.includes('manager')) {
    activeLinks = managerLinks;
  }

  const sidebarContent = (
    <>
      <div className="p-6 flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--role-accent)] shadow-lg shadow-[color:color-mix(in_srgb,var(--role-accent)_28%,transparent)]">
            <Utensils className="text-white" size={20} />
          </div>
          <span className="text-xl font-black text-gray-900 italic">FitBite</span>
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="md:hidden p-2 rounded-xl text-gray-500 hover:bg-gray-100 min-h-[44px] min-w-[44px] flex items-center justify-center"
          aria-label="Đóng menu"
        >
          <X size={20} />
        </button>
      </div>

      <nav className="flex-1 px-4 space-y-1 overflow-y-auto" aria-label="Điều hướng chính">
        {activeLinks.map((link) => (
          <Link
            key={link.path}
            to={link.path}
              onClick={() => setMobileOpen(false)}
            className={cn(
              "flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold transition-all min-h-[44px]",
              location.pathname === link.path
                ? "bg-[var(--role-accent-soft)] text-[color:var(--role-accent)]"
                : "text-gray-500 hover:bg-gray-50 hover:text-gray-900"
            )}
          >
            <link.icon size={20} />
            {link.label}
          </Link>
        ))}
      </nav>

      <div className="p-4 border-t border-gray-50">
        {logoutError && <p role="alert" className="text-xs text-red-600 mb-2">{logoutError}</p>}
        <button
          onClick={handleLogout}
          disabled={isLoggingOut}
          className="w-full flex items-center gap-3 px-4 py-3 text-sm font-bold text-red-500 hover:bg-red-50 rounded-xl transition-all min-h-[44px]"
        >
          <LogOut size={20} />
          {isLoggingOut ? 'Đang đăng xuất...' : 'Đăng xuất'}
        </button>
      </div>
    </>
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setMobileOpen(true)}
        className="fixed left-4 top-4 z-40 flex h-11 w-11 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-700 shadow-md md:hidden"
        aria-label="Mở menu"
      >
        <Menu size={20} />
      </button>
      <aside className="hidden md:flex sticky top-0 h-screen w-64 shrink-0 flex-col border-r border-[color:var(--role-border)] bg-[var(--role-surface)]/95 backdrop-blur-md">
        {sidebarContent}
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <button
            type="button"
            className="fixed inset-0 bg-black/40"
            aria-label="Đóng menu"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 flex h-full w-64 max-w-[80vw] flex-col border-r border-[color:var(--role-border)] bg-white shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}