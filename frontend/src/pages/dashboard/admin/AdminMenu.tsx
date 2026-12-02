import { useState, type FormEvent, type ChangeEvent } from 'react';
import { Plus, Edit2, MessageCircle, Upload, AlertTriangle, RefreshCw } from 'lucide-react';
import AdminPage, { AdminModal, Notice, Pagination, actionClass, fieldClass, panelClass, secondaryClass, useAdminResource } from '@/components/dashboard/AdminPage';
import AdminFoodReviews from '@/components/dashboard/AdminFoodReviews';
import { apiError, csv, money } from '@/lib/admin';
import { allergenLabels, COMMON_ALLERGENS, computeAtwaterStatus, foodToForm, foodPayload, goalLabels, type FoodItem } from '@/lib/admin-food';
import api from '@/services/api';

type FoodList = { foods: FoodItem[]; pagination: { total: number; page: number; total_pages: number; }; };
type HideConfirmState = { food: FoodItem; referencedOrdersCount: number; pendingOrdersCount: number; } | null;

export default function AdminMenu() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [goal, setGoal] = useState('');
  const [status, setStatus] = useState('');
  const params = new URLSearchParams({ page: String(page), limit: '20', sortBy: 'createdAt', order: 'desc', ...(query ? { search: query } : {}), ...(goal ? { goalTags: goal } : {}) });
  const resource = useAdminResource<FoodList>('/foods?' + params);
  const [editing, setEditing] = useState<FoodItem | null | undefined>(undefined);
  const [form, setForm] = useState(() => foodToForm());
  const [confirmCalorieMismatch, setConfirmCalorieMismatch] = useState(false);
  const [conflictStale, setConflictStale] = useState(false);
  const [hideConfirm, setHideConfirm] = useState<HideConfirmState>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');
  const [reviewFood, setReviewFood] = useState<FoodItem | null>(null);

  const atwater = computeAtwaterStatus(form.calories, form.protein, form.carb, form.fat);

  const open = (food?: FoodItem) => {
    setEditing(food || null);
    setForm(foodToForm(food));
    setConfirmCalorieMismatch(false);
    setConflictStale(false);
    setFormError('');
    setSuccess('');
  };

  const reloadEditingFood = async () => {
    if (!editing) return;
    setBusy(true);
    setFormError('');
    try {
      const response = await api.get<{ result: FoodItem }>('/foods/' + editing._id);
      const fresh = response.data.result;
      setEditing(fresh);
      setForm(foodToForm(fresh));
      setConflictStale(false);
      setConfirmCalorieMismatch(false);
      resource.reload();
    } catch (err) {
      setFormError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault(); if (busy || uploading) return;
    if (atwater.mismatch && !confirmCalorieMismatch) {
      setFormError('Vui lòng tích xác nhận giữ nguyên mức calo do chênh lệch >10% so với công thức Atwater (4P + 4C + 9F).');
      return;
    }
    setBusy(true); setFormError(''); setConflictStale(false);
    try {
      const payload = foodPayload(form, editing?.reservedStock ?? 0);
      if (editing) {
        await api.put('/foods/' + editing._id, {
          ...payload,
          cost_price: form.cost_price.trim() === '' ? null : Number(form.cost_price),
          isActive: editing.isActive,
          version: editing.version ?? 0,
          confirmCalorieMismatch
        });
      } else {
        await api.post('/foods', {
          ...payload,
          isActive: true,
          confirmCalorieMismatch
        });
      }
      setEditing(undefined); setSuccess('Đã lưu món ăn.'); resource.reload();
    } catch (err) {
      const statusCode = (err as { response?: { status?: number } })?.response?.status;
      if (statusCode === 409) setConflictStale(true);
      setFormError(apiError(err));
    } finally { setBusy(false); }
  };

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; if (!file) return;
    event.target.value = '';
    if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) { setFormError('Chọn ảnh không quá 5MB.'); return; }
    setUploading(true); setFormError('');
    try {
      const body = new FormData(); body.append('image', file);
      const response = await api.post('/medias/upload-image', body);
      const url = response.data.result?.[0];
      if (typeof url !== 'string' || !url) throw new Error('Không nhận được đường dẫn ảnh.');
      setForm(previous => ({ ...previous, images: [previous.images.trim(), url].filter(Boolean).join('\n') }));
    } catch (err) { setFormError(apiError(err)); } finally { setUploading(false); }
  };

  const requestHideOrReopen = async (food: FoodItem) => {
    if (busy) return;
    if (!food.isActive) {
      setBusy(true); setError(''); setSuccess('');
      try {
        await api.patch('/foods/' + food._id, { isActive: true, expectedVersion: food.version ?? 0 });
        resource.reload();
        setSuccess('Đã mở bán lại món ăn.');
      } catch (err) {
        setError(apiError(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true); setError(''); setSuccess('');
    try {
      const refRes = await api.get<{ result: { referencedOrdersCount: number; pendingOrdersCount: number } }>(
        `/foods/${food._id}/references`
      );
      setHideConfirm({
        food,
        referencedOrdersCount: refRes.data.result.referencedOrdersCount,
        pendingOrdersCount: refRes.data.result.pendingOrdersCount
      });
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmSoftHide = async () => {
    if (!hideConfirm || busy) return;
    setBusy(true); setError(''); setSuccess('');
    try {
      const res = await api.delete<{ message?: string }>('/foods/' + hideConfirm.food._id);
      setHideConfirm(null);
      resource.reload();
      setSuccess(res.data?.message || 'Đã chuyển món sang trạng thái ẩn (giữ nguyên dữ liệu đơn hàng).');
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleAllergenTag = (ingredientIndex: number, tag: string) => {
    setForm((prev) => ({
      ...prev,
      ingredients: prev.ingredients.map((item, idx) => {
        if (idx !== ingredientIndex) return item;
        const current = csv(item.allergyTags);
        const next = current.includes(tag) ? current.filter((t) => t !== tag) : [...current, tag];
        return { ...item, allergyTags: next.join(', ') };
      })
    }));
  };

  const getAvailableQty = (food: FoodItem) => food.availability?.availableQuantity ?? Math.max(0, food.stock - (food.reservedStock ?? 0));

  const rows = (resource.data?.foods || []).filter((food) => {
    if (!status) return true;
    const avail = getAvailableQty(food);
    if (status === 'active') return food.isActive && avail > 0;
    if (status === 'oos') return food.isActive && avail <= 0;
    return !food.isActive;
  });
  return <AdminPage title="Quản lý món ăn" {...resource} onReload={undefined}>

    {error && <Notice error>
      {error}
    </Notice>}
    {success && <Notice>
      {success}
    </Notice>}

    <section className={panelClass + ' space-y-5'}>

      <div className="flex justify-between items-center gap-4">
        <h2 className="text-xl font-black text-gray-900">Danh mục món ăn</h2>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className={secondaryClass}
            disabled={busy || resource.loading}
            onClick={resource.reload}
          >
            <RefreshCw size={15} className={resource.loading ? 'animate-spin' : ''} />
            Tải lại
          </button>
          <button className={actionClass} disabled={busy} onClick={() => open()}><Plus size={16} />Thêm món ăn</button>
        </div>
      </div>

      <form onSubmit={event => { event.preventDefault(); setQuery(search.trim()); setPage(1); }} className="flex flex-wrap items-center gap-3">

        <input
          aria-label="Tìm món ăn"
          className={fieldClass + ' md:!w-64'}
          placeholder="Tìm tên món, có hoặc không dấu..."
          value={search}
          onChange={event => setSearch(event.target.value)} />

        <select
          aria-label="Mục tiêu dinh dưỡng"
          className={fieldClass + ' md:!w-48'}
          value={goal}
          onChange={event => { setGoal(event.target.value); setPage(1); }}>
          <option value="">Tất cả mục tiêu</option>
          {Object.entries(goalLabels).map(([key, label]) => <option key={key} value={key}>
            {label}
          </option>)}
        </select>

        <select
          aria-label="Trạng thái món trên trang"
          className={fieldClass + ' md:!w-56'}
          value={status}
          onChange={event => setStatus(event.target.value)}>
          <option value="">Tất cả trạng thái</option>
          <option value="active">Đang bán (còn hàng)</option>
          <option value="oos">Hết hàng (tồn kho = 0)</option>
          <option value="inactive">Đã ẩn (soft-hide)</option>
        </select>
        <button className={secondaryClass}>Tìm kiếm</button>
      </form>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] text-left text-sm">
          <thead className="text-xs uppercase text-gray-400 border-b border-gray-100">
            <tr>
              {['Món ăn', 'Giá bán / Giá vốn', 'Dinh dưỡng', 'Tồn kho', 'Trạng thái', 'Thao tác'].map(label => <th key={label} className="p-4">
                {label}
              </th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.map(food => {
              const availableQty = getAvailableQty(food);
              const isOos = food.isActive && availableQty <= 0;
              return <tr key={food._id} className="hover:bg-gray-50/60">
                <td className="p-4">
                  <div className="flex gap-3 items-center">
                    <img src={food.images?.[0]} alt={food.name} className="w-12 h-12 rounded-xl object-cover bg-gray-50" />
                    <div>
                      <p className="font-bold text-gray-900">
                        {food.name}
                      </p>
                      <p className="text-xs text-gray-500">
                        {food.goalTags?.map(value => goalLabels[value] || value).join(' · ')}
                      </p>
                      <p className="text-xs text-gray-400">{food.rating ?? 0}/5 · {food.reviewCount ?? 0} đánh giá · v{food.version ?? 0}</p>
                    </div>
                  </div>
                </td>
                <td className="p-4 whitespace-nowrap">
                  <p className="font-black text-gray-900">{money(food.price)}</p>
                  <p className="text-xs text-gray-500">
                    Vốn: {food.cost_price != null ? money(food.cost_price) : <span className="text-amber-700 font-semibold">Ước tính</span>}
                  </p>
                </td>
                <td className="p-4 text-xs text-gray-600">
                  <p>{food.calories} kcal</p>
                  <p>P: {food.nutrition?.protein ?? 0}g · C: {food.nutrition?.carb ?? 0}g · F: {food.nutrition?.fat ?? 0}g</p>
                </td>
                <td className="p-4 text-xs">
                  <p>Tổng: {food.stock}</p>
                  <p>Đang giữ: {food.reservedStock ?? 0}</p>
                  <strong className={availableQty <= 0 ? 'text-red-600' : ''}>Có thể bán: {availableQty}</strong>
                </td>
                <td className="p-4">
                  <span
                    className={
                      'px-3 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 ' +
                      (!food.isActive
                        ? 'bg-gray-100 text-gray-600'
                        : isOos
                          ? 'bg-red-50 text-red-700 border border-red-200'
                          : 'bg-green-50 text-green-700')
                    }>
                    {!food.isActive ? 'Đã ẩn' : isOos ? 'Hết hàng' : 'Đang bán'}
                  </span>
                </td>
                <td className="p-4">
                  <div className="flex flex-wrap gap-2">
                    <button className={secondaryClass + ' min-h-[44px]'} disabled={busy} onClick={() => open(food)}><Edit2 size={14} />Sửa</button>
                    <button className={secondaryClass + ' min-h-[44px]'} disabled={busy} onClick={() => requestHideOrReopen(food)}>
                      {food.isActive ? 'Ẩn món' : 'Mở bán'}
                    </button>
                    <button className={secondaryClass + ' min-h-[44px]'} onClick={() => setReviewFood(food)}><MessageCircle size={14} />Đánh giá</button>
                  </div>
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>

      {!resource.loading && !resource.error && rows.length === 0 && <p className="text-center text-gray-500 py-8">Không có món phù hợp trên trang này.</p>}

      {resource.data && <Pagination page={page} total={resource.data.pagination.total} limit={20} onPage={setPage} busy={resource.loading || busy} />}
    </section>

    {reviewFood && <AdminFoodReviews key={reviewFood._id} foodId={reviewFood._id} name={reviewFood.name} onChanged={resource.reload} />}

    {editing !== undefined && <AdminModal title={editing ? 'Chỉnh sửa món ăn' : 'Thêm món ăn'} busy={busy || uploading} onClose={() => setEditing(undefined)}>

      <form onSubmit={save} className="space-y-5">

        {formError && <Notice error>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{formError}</span>
            {conflictStale && editing && (
              <button type="button" onClick={reloadEditingFood} className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-red-700 border border-red-200 hover:bg-red-50 min-h-[36px]">
                <RefreshCw size={13} /> Tải lại dữ liệu mới nhất
              </button>
            )}
          </div>
        </Notice>}

        <label className="block text-sm font-bold space-y-1">Tên món<input required className={fieldClass} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>

        <label className="block text-sm font-bold space-y-1">Mô tả<textarea
          required
          rows={3}
          className={fieldClass}
          value={form.description}
          onChange={event => setForm({ ...form, description: event.target.value })} /></label>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {([
            ['price', 'Giá bán (đ)'],
            ['cost_price', 'Giá vốn (đ - tùy chọn)'],
            ['calories', 'Calo (kcal)'],
            ['stock', 'Tồn kho tổng'],
            ['protein', 'Protein (g)'],
            ['carb', 'Carb (g)'],
            ['fat', 'Fat (g)']
          ] as const).map(([key, label]) => <label key={key} className="text-sm font-bold space-y-1">
            {label}
            <input
              required={key !== 'cost_price'}
              type="number"
              min={key === 'price' ? '0.01' : key === 'stock' ? editing?.reservedStock ?? 0 : 0}
              step={key === 'stock' || key === 'cost_price' ? '1' : 'any'}
              placeholder={key === 'cost_price' ? 'Để trống nếu ước tính' : undefined}
              className={fieldClass}
              value={form[key]}
              onChange={event => {
                setForm({ ...form, [key]: event.target.value });
                if (key === 'calories' || key === 'protein' || key === 'carb' || key === 'fat') {
                  setConfirmCalorieMismatch(false);
                }
              }} />
          </label>)}
        </div>

        {atwater.valid && (
          <div className={'rounded-2xl p-4 text-xs border ' + (atwater.mismatch ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-gray-50 border-gray-200 text-gray-600')}>
            <p className="font-bold flex items-center gap-1.5">
              {atwater.mismatch && <AlertTriangle size={15} className="text-amber-600 shrink-0" />}
              Đối chiếu Atwater (4P + 4C + 9F): <strong>{atwater.formulaCalories} kcal</strong> (chênh lệch {atwater.deviationPercent}%)
            </p>
            {atwater.mismatch && (
              <div className="mt-2 space-y-2">
                <p>{atwater.message}</p>
                <label className="flex items-start gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-amber-600"
                    checked={confirmCalorieMismatch}
                    onChange={(e) => setConfirmCalorieMismatch(e.target.checked)}
                  />
                  <span>Tôi xác nhận giữ nguyên mức calo khai báo ({form.calories} kcal), không ghi đè tự động.</span>
                </label>
              </div>
            )}
          </div>
        )}

        {editing && <p className="text-xs text-gray-500">Phiên bản đồng bộ: v{editing.version ?? 0} · Đang giữ cho đơn chờ: {editing.reservedStock ?? 0}. Tồn kho tổng không được thấp hơn lượng đang giữ.</p>}

        <label className="block text-sm font-bold space-y-1">Ảnh món ăn (mỗi đường dẫn một dòng)<textarea
          required
          rows={3}
          className={fieldClass}
          value={form.images}
          onChange={event => setForm({ ...form, images: event.target.value })} /></label>

        <label className="inline-flex items-center gap-2 text-sm font-bold text-blue-700">
          <Upload size={16} />
          {uploading ? 'Đang tải ảnh...' : 'Thêm ảnh từ máy'}
          <input type="file" accept="image/*" className="max-w-56" disabled={uploading || busy} onChange={upload} />
        </label>

        <div className="flex gap-2 flex-wrap">
          {form.images.split('\n').filter(Boolean).map((image, index) => <img key={index} src={image} alt={'Ảnh món ' + (index + 1)} className="w-20 h-20 rounded-xl object-cover" />)}
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-bold">Mục tiêu dinh dưỡng</legend>
          <div className="flex gap-5 flex-wrap">
            {Object.entries(goalLabels).map(([value, label]) => <label key={value} className="text-sm flex gap-2 items-center">
              <input
                type="checkbox"
                checked={form.goalTags.includes(value)}
                onChange={event => setForm({ ...form, goalTags: event.target.checked ? [...form.goalTags, value] : form.goalTags.filter(goal => goal !== value) })} />
              {label}
            </label>)}
          </div>
        </fieldset>

        <label className="block text-sm font-bold space-y-1">Nhãn món (ngăn cách bằng dấu phẩy)<input className={fieldClass} value={form.tags} onChange={event => setForm({ ...form, tags: event.target.value })} /></label>

        <fieldset className="space-y-3">
          <legend className="text-sm font-bold">Nguyên liệu và dị ứng</legend>
          {form.ingredients.map((ingredient, index) => {
            const activeTags = csv(ingredient.allergyTags);
            return <div key={index} className="rounded-2xl border border-gray-100 p-3 space-y-2">
              <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3">
                <label className="text-xs text-gray-500">Tên nguyên liệu<input
                  required
                  className={fieldClass}
                  value={ingredient.name}
                  onChange={event => setForm({ ...form, ingredients: form.ingredients.map((item, i) => i === index ? { ...item, name: event.target.value } : item) })} /></label>
                <label className="text-xs text-gray-500">Dị ứng (ngăn cách bằng dấu phẩy)<input
                  className={fieldClass}
                  value={ingredient.allergyTags}
                  onChange={event => setForm({ ...form, ingredients: form.ingredients.map((item, i) => i === index ? { ...item, allergyTags: event.target.value } : item) })} /></label>
                <button
                  type="button"
                  className={secondaryClass + ' self-end min-h-[44px]'}
                  disabled={form.ingredients.length <= 1}
                  onClick={() => setForm({ ...form, ingredients: form.ingredients.filter((_, i) => i !== index) })}>Bỏ</button>
              </div>
              <div className="flex flex-wrap gap-1.5 items-center">
                <span className="text-[11px] font-bold text-gray-400">Chọn nhanh dị ứng:</span>
                {COMMON_ALLERGENS.map((tag) => {
                  const selected = activeTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleAllergenTag(index, tag)}
                      className={'rounded-full px-2.5 py-1 text-[11px] font-bold border transition ' + (selected ? 'bg-amber-100 text-amber-800 border-amber-300' : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50')}
                    >
                      {allergenLabels[tag] || tag}
                    </button>
                  );
                })}
              </div>
            </div>;
          })}
          <button
            type="button"
            className={secondaryClass}
            onClick={() => setForm({ ...form, ingredients: [...form.ingredients, { name: '', allergyTags: '' }] })}>Thêm nguyên liệu</button>
        </fieldset>

        <div className="flex justify-end gap-3">
          <button type="button" className={secondaryClass + ' min-h-[44px]'} disabled={busy || uploading} onClick={() => setEditing(undefined)}>Hủy</button>
          <button className={actionClass + ' min-h-[44px]'} disabled={busy || uploading}>
            {busy ? 'Đang lưu...' : 'Lưu món ăn'}
          </button>
        </div>
      </form>
    </AdminModal>}

    {hideConfirm && (
      <AdminModal title="Xác nhận ẩn món ăn (Soft-Hide)" busy={busy} onClose={() => setHideConfirm(null)}>
        <div className="space-y-4 text-sm text-gray-700">
          <p>
            Bạn sắp ẩn món <strong>{hideConfirm.food.name}</strong> khỏi thực đơn bán hàng.
          </p>
          {hideConfirm.referencedOrdersCount > 0 ? (
            <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 text-amber-900">
              <p className="font-bold">Cảnh báo dữ liệu đơn hàng liên quan</p>
              <p className="mt-1">
                Món ăn này đang xuất hiện trong <strong>{hideConfirm.referencedOrdersCount}</strong> đơn hàng
                {hideConfirm.pendingOrdersCount > 0 ? ` (gồm ${hideConfirm.pendingOrdersCount} đơn đang xử lý)` : ''}.
                Hệ thống sẽ ẩn món thay vì xóa cứng để bảo toàn lịch sử đơn và báo cáo tài chính.
              </p>
            </div>
          ) : (
            <p className="text-gray-500">Món ăn chưa phát sinh đơn hàng. Khi ẩn, khách hàng sẽ không thể đặt thêm món này.</p>
          )}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className={secondaryClass + ' min-h-[44px]'} disabled={busy} onClick={() => setHideConfirm(null)}>
              Hủy
            </button>
            <button type="button" className={actionClass + ' min-h-[44px] !bg-amber-600 hover:!bg-amber-700'} disabled={busy} onClick={confirmSoftHide}>
              {busy ? 'Đang xử lý...' : 'Xác nhận ẩn món'}
            </button>
          </div>
        </div>
      </AdminModal>
    )}
  </AdminPage>;
}
