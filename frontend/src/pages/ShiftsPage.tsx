import * as React from 'react';
import {
  Box, Typography, TextField, Alert, CircularProgress, Chip, Paper, Collapse, ButtonBase, Button,
  Dialog, DialogTitle, DialogContent, DialogActions, ToggleButtonGroup, ToggleButton, Snackbar,
} from '@mui/material';
import { ExpandMore as ExpandIcon } from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import {
  useShiftCurrent, useShifts, useShiftDetails, parseUtc, useUnfinishedReceipts, useRetryReceipt, useReturnCheckFiscal, payLabel,
  useCancelCheckAll, useSiteOrders, useCloseSiteOrder, useSiteOrderFiscal, useSiteOrderPrecheck, useCancelSiteOrder,
  useChangeShiftOrderPayment, useRefundPosOrder, atolText,
  type ShiftRow, type ShiftDetails, type UnfinishedReceipt, type SiteOrder, type CancelAllResult,
} from '../api/waiter';
import { apiError } from '../api/inventory';
import { todayMsk } from '../api/haccp';
import { useCan, P } from '../auth/permissions';
import { ShiftBar, PushButton } from './WaiterPage';
import DiscountDialog from '../components/DiscountDialog';
import { discountOf, type DiscountType } from '../utils/discount';
import PosDraftDialogs from './PosDraftDialogs';
import type { PosOrder } from '../api/pos';

const money = (v: number) => `${Math.round(v).toLocaleString('ru-RU')} ₽`;
const time = (iso: string) => parseUtc(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const day = (iso: string) => new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' });
const addDays = (d: string, n: number) => {
  const x = new Date(d + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

const STATUS: Record<string, { text: string; color: 'default' | 'success' | 'warning' }> = {
  open: { text: 'открыт', color: 'warning' },
  closed: { text: 'оплачен', color: 'success' },
  cancelled: { text: 'отменён', color: 'default' },
};

const fiscalText = (f: ShiftDetails['checks'][number]['fiscal']) =>
  !f ? null : f.status === 'done' ? `ФД ${f.fiscalDocumentNumber ?? '—'}` : f.status === 'processing' ? 'касса не ответила' : 'не пробит';

/** Кассовые чеки, которые не пробились: повторить или узнать у кассы, пробит ли */
const UnfinishedReceipts: React.FC = () => {
  const { data = [] } = useUnfinishedReceipts(true);
  const retry = useRetryReceipt();
  const [msg, setMsg] = React.useState<{ id: number; ok: boolean; text: string } | null>(null);
  if (data.length === 0) return null;
  const run = async (r: UnfinishedReceipt) => {
    setMsg(null);
    try {
      const res = await retry.mutateAsync(r);
      setMsg({ id: r.id, ok: res.status === 'done', text: res.status === 'done' ? `Пробит · ФД ${res.fiscalDocumentNumber ?? '—'}` : res.error ?? 'Касса ещё не ответила' });
    } catch (e) { setMsg({ id: r.id, ok: false, text: apiError(e) }); }
  };
  return (
    <Paper variant="outlined" sx={{ borderRadius: '16px', p: 2, borderColor: 'error.main' }}>
      <Typography sx={{ fontWeight: 800 }}>Непробитые кассовые чеки · {data.length}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Деньги получены, а чек на кассе не пробит. Пробейте их до закрытия смены (Z-отчёта); если касса не ответила — сначала «Проверить»: второй чек не пробьётся.
      </Typography>
      {data.map(r => (
        <Box key={r.id} sx={{ display: 'flex', gap: 1.5, alignItems: 'center', py: 0.75, borderTop: 1, borderColor: 'divider', flexWrap: 'wrap' }}>
          <Box sx={{ flex: 1, minWidth: 200 }}>
            <Typography sx={{ fontWeight: 700 }}>
              {r.kind === 'sell' ? 'Продажа' : 'Возврат'} · {r.banquetId != null ? `банкет №${r.banquetId}` : r.checkId != null ? `стол ${r.table ?? '—'}${r.label ? ` · ${r.label}` : ''}` : `заказ #${r.orderId}`}
              {' · '}{money(r.total)}{r.paymentMethod ? ` · ${payLabel(r.paymentMethod)}` : ''}
            </Typography>
            <Typography variant="body2" color={r.status === 'processing' ? 'warning.main' : 'error.main'}>
              {parseUtc(r.createdAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {r.error ?? (r.status === 'processing' ? 'касса не ответила' : 'не пробит')}
            </Typography>
            {msg?.id === r.id && <Typography variant="body2" color={msg.ok ? 'success.main' : 'error.main'}>{msg.text}</Typography>}
          </Box>
          <Button variant="contained" size="small" disabled={retry.isPending} onClick={() => run(r)}>
            {r.status === 'processing' ? 'Проверить' : 'Пробить'}
          </Button>
        </Box>
      ))}
    </Paper>
  );
};

/** Подробности смены: официанты и все чеки */
const CANCEL_REASONS = ['Гость передумал', 'Ошибка заказа', 'Долго ждали', 'Нет в наличии', 'Гость не пришёл'];

const cancelText = (r: CancelAllResult, what: string) =>
  (r.returned ? 'Чек возврата пробит. ' : '') +
  (r.cancelled ? `${what} отменён` : r.pending > 0
    ? `Убрано ${r.done}, ждёт кухню ${r.pending} — ${what.toLowerCase()} отменится, когда кухня подтвердит`
    : `Убрано ${r.done}`);

/** Отменить всё: причина; блюда убираются по правилам отмены (начатые — с подтверждением кухни, готовые — со списанием) */
const CancelAllDialog: React.FC<{
  title: string; warning?: string; onClose: () => void;
  onSubmit: (reason: string) => Promise<CancelAllResult>; onDone: (r: CancelAllResult) => void;
}> = ({ title, warning, onClose, onSubmit, onDone }) => {
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const submit = async () => {
    setBusy(true); setErr('');
    try { onDone(await onSubmit(reason.trim())); }
    catch (e) { setErr(apiError(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} maxWidth="xs" fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Typography variant="body2" color="text.secondary">
          Не принятые кухней блюда убираются сразу, принятые и готовящиеся — после подтверждения кухни, готовые или отданные — со списанием продуктов.
        </Typography>
        {warning && <Alert severity="warning">{warning}</Alert>}
        <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
          {CANCEL_REASONS.map(r => <Chip key={r} label={r} color={reason === r ? 'primary' : 'default'} onClick={() => setReason(r)} />)}
        </Box>
        <TextField size="small" label="Причина" value={reason} onChange={e => setReason(e.target.value)} slotProps={{ htmlInput: { maxLength: 300 } }} />
        {err && <Alert severity="error">{err}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 3 }}>
        <Button onClick={onClose} disabled={busy} sx={{ color: 'text.secondary' }}>Назад</Button>
        <Button variant="contained" color="error" onClick={submit} disabled={busy || !reason.trim()}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>Отменить всё</Button>
      </DialogActions>
    </Dialog>
  );
};

const SITE_STATUS_COLOR: Record<string, 'default' | 'success' | 'warning' | 'info'> = {
  'Новый': 'info', 'Принят': 'info', 'Готовится': 'warning', 'Готов': 'success', 'В пути': 'warning', 'Доставлен': 'success', 'Выполнен': 'success', 'Отменён': 'default',
};

/** Закрыть заказ с сайта: способ оплаты → чек в АТОЛ */
const CloseSiteDialog: React.FC<{ order: SiteOrder; onClose: () => void; onDone: (text: string) => void }> = ({ order, onClose, onDone }) => {
  const close = useCloseSiteOrder();
  const online = order.paymentMethod === 'online';
  const [method, setMethod] = React.useState<string>(online ? 'online' : order.paymentMethod === 'card' ? 'card' : 'cash');
  const [err, setErr] = React.useState('');
  const canDiscount = useCan()(P.Discounts) && !online;
  const [disc, setDisc] = React.useState<{ type: DiscountType; value: number } | null>(null);
  const [discOpen, setDiscOpen] = React.useState(false);
  const goods = Math.max(0, order.total - (order.deliveryPrice ?? 0));
  const discount = disc ? discountOf(disc.type, disc.value, goods) : 0;
  const submit = async () => {
    setErr('');
    try {
      const r = await close.mutateAsync({ id: order.id, paymentMethod: method,
        ...(disc ? { discountType: disc.type, discountValue: disc.value } : {}) });
      onDone(`Заказ #${order.id} закрыт · ${payLabel(method === 'online' ? 'онлайн' : method)}. ${atolText(r.fiscal, r.fiscalSkipped)}`);
    } catch (e) { setErr(apiError(e)); }
  };
  return (
    <Dialog open onClose={() => !close.isPending && onClose()} maxWidth="xs" fullWidth>
      <DialogTitle>Закрыть заказ #{order.id} · {money(order.total - discount)}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography variant="body2" color="text.secondary">{order.deliveryType} · {order.customerName}{order.phone ? ` · ${order.phone}` : ''}</Typography>
        {canDiscount && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Button size="small" onClick={() => setDiscOpen(true)}>{disc ? 'Изменить скидку' : 'Добавить скидку'}</Button>
            {discount > 0 && <Typography variant="body2" color="text.secondary">{money(order.total)} − {money(discount)}</Typography>}
          </Box>
        )}
        <DiscountDialog open={discOpen} base={goods} type={disc?.type} value={disc?.value} onClose={() => setDiscOpen(false)}
          onSave={(type, value) => setDisc(type && value ? { type, value } : null)} />
        {online ? (
          <Alert severity="info">Оплачен онлайн — способ оплаты не меняется.</Alert>
        ) : (
          <ToggleButtonGroup exclusive fullWidth value={method} onChange={(_, v) => v && setMethod(v)}>
            <ToggleButton value="card">Карта</ToggleButton>
            <ToggleButton value="cash">Наличные (АТОЛ)</ToggleButton>
          </ToggleButtonGroup>
        )}
        {err && <Alert severity="error">{err}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 3 }}>
        <Button onClick={onClose} disabled={close.isPending} sx={{ color: 'text.secondary' }}>Назад</Button>
        <Button variant="contained" color="secondary" onClick={submit} disabled={close.isPending}
          startIcon={close.isPending ? <CircularProgress size={16} color="inherit" /> : undefined}>
          Закрыть
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const ChangeOrderPaymentDialog: React.FC<{ orderId: number; currentMethod: string; onClose: () => void; onDone: (text: string) => void }> = ({ orderId, currentMethod, onClose, onDone }) => {
  const change = useChangeShiftOrderPayment();
  const nextMethod: 'cash' | 'card' = currentMethod === 'cash' ? 'card' : 'cash';
  const [err, setErr] = React.useState('');
  const submit = async () => {
    setErr('');
    try {
      const result = await change.mutateAsync({ id: orderId, paymentMethod: nextMethod });
      const fiscal = result.fiscal?.status === 'done'
        ? `Новый чек пробит · ФД ${result.fiscal.fiscalDocumentNumber ?? '—'}`
        : result.fiscal?.status === 'processing' ? 'Новый чек отправлен в кассу на проверку'
          : result.fiscal?.status === 'error' ? `Новый чек не пробит: ${result.fiscal.error ?? 'ошибка кассы'}` : 'Фискальный чек не требовался';
      onDone(`Заказ #${orderId}: оплата изменена на ${payLabel(nextMethod)}. ${result.returned ? 'Старый чек возвращён. ' : ''}${fiscal}`);
    } catch (e) { setErr(apiError(e)); }
  };
  return (
    <Dialog open onClose={() => !change.isPending && onClose()} maxWidth="xs" fullWidth>
      <DialogTitle>Изменить оплату заказа #{orderId}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Typography variant="body2" color="text.secondary">
          {payLabel(currentMethod)} → {payLabel(nextMethod)}. Если старый фискальный чек пробит, касса сначала оформит возврат, затем чек с новым способом оплаты.
        </Typography>
        <Alert severity="info">Сначала верните гостю оплату прежним способом и примите её новым способом. Онлайн-оплата сайта здесь не меняется.</Alert>
        {err && <Alert severity="error">{err}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 3 }}>
        <Button onClick={onClose} disabled={change.isPending}>Назад</Button>
        <Button variant="contained" onClick={submit} disabled={change.isPending}
          startIcon={change.isPending ? <CircularProgress size={16} color="inherit" /> : undefined}>
          Сменить на {payLabel(nextMethod)}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const RefundPosOrderDialog: React.FC<{ orderId: number; onClose: () => void; onDone: (text: string) => void }> = ({ orderId, onClose, onDone }) => {
  const refund = useRefundPosOrder();
  const [reason, setReason] = React.useState('');
  const [err, setErr] = React.useState('');
  const submit = async () => {
    setErr('');
    try {
      const result = await refund.mutateAsync({ id: orderId, reason: reason.trim() });
      onDone(`Заказ #${orderId}: возврат зарегистрирован${result.returned ? ` · чек возврата ФД ${result.returned.fiscalDocumentNumber ?? '—'}` : ''}. Деньги верните гостю через кассу или терминал.`);
    } catch (e) { setErr(apiError(e)); }
  };
  return (
    <Dialog open onClose={() => !refund.isPending && onClose()} maxWidth="xs" fullWidth>
      <DialogTitle>Вернуть оплату по заказу #{orderId}?</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Alert severity="warning">Деньги нужно фактически вернуть гостю наличными или через терминал. Если фискальный чек пробит, система также пробьёт чек возврата.</Alert>
        <TextField size="small" label="Причина возврата" value={reason} onChange={e => setReason(e.target.value)} slotProps={{ htmlInput: { maxLength: 300 } }} />
        {err && <Alert severity="error">{err}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 3 }}>
        <Button onClick={onClose} disabled={refund.isPending}>Назад</Button>
        <Button variant="contained" color="error" onClick={submit} disabled={refund.isPending || reason.trim().length < 3}
          startIcon={refund.isPending ? <CircularProgress size={16} color="inherit" /> : undefined}>Зарегистрировать возврат</Button>
      </DialogActions>
    </Dialog>
  );
};

/** Заказы с сайта (доставка и самовывоз): закрывает менеджер — оплата и чек в АТОЛ; отмена всего заказа */
const SiteOrdersPanel: React.FC = () => {
  const { data, isLoading, error } = useSiteOrders(true);
  const cancel = useCancelSiteOrder();
  const fiscal = useSiteOrderFiscal();
  const precheck = useSiteOrderPrecheck();
  const [closing, setClosing] = React.useState<SiteOrder | null>(null);
  const [cancelling, setCancelling] = React.useState<SiteOrder | null>(null);
  const [changingPayment, setChangingPayment] = React.useState<SiteOrder | null>(null);
  const [editing, setEditing] = React.useState<PosOrder | null>(null);
  const [selectedOrder, setSelectedOrder] = React.useState<SiteOrder | null>(null);
  const [toast, setToast] = React.useState('');
  const [showDone, setShowDone] = React.useState(false);
  if (isLoading) return null;
  if (error) return <Alert severity="error">{apiError(error, 'Не удалось загрузить заказы с сайта')}</Alert>;
  const all = data ?? [];
  const waiting = all.filter(o => !o.closedAt && o.status !== 'Отменён');
  const done = all.filter(o => o.closedAt || o.status === 'Отменён');
  if (all.length === 0) return null;
  const rows = showDone ? [...waiting, ...done] : waiting;
  const retry = async (o: SiteOrder) => {
    try { const f = await fiscal.mutateAsync(o.id); setToast(`Заказ #${o.id}: ${atolText(f)}`); }
    catch (e) { setToast(apiError(e)); }
  };
  const printPrecheck = async (o: SiteOrder) => {
    try { await precheck.mutateAsync(o.id); setToast(`Предчек заказа #${o.id} отправлен на печать`); }
    catch (e) { setToast(apiError(e)); }
  };
  const editOrder = (o: SiteOrder) => setEditing({
    id: o.id, status: o.status, total: o.total, customerName: o.customerName, phone: o.phone,
    deliveryType: o.deliveryType, paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus,
    source: 'online', notes: o.notes, createdAt: o.createdAt, completedAt: null,
    fiscal: o.fiscal ? { kind: o.fiscal.kind === 'return' ? 'sellReturn' : 'sell', status: o.fiscal.status,
      error: o.fiscal.error, fiscalDocumentNumber: o.fiscal.fiscalDocumentNumber } : null,
    sold: !!o.fiscal?.sold, manualDiscount: o.manualDiscount, items: o.items,
  });
  return (
    <Paper variant="outlined" sx={{ borderRadius: '16px', p: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
        <Typography sx={{ fontWeight: 800, flex: 1 }}>Заказы с сайта · ждут закрытия: {waiting.length}</Typography>
        {done.length > 0 && <Button size="small" onClick={() => setShowDone(v => !v)}>{showDone ? 'Скрыть закрытые' : `Закрытые сегодня (${done.length})`}</Button>}
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Доставку и самовывоз закрывает менеджер или администратор: способ оплаты, чек уходит в АТОЛ.
      </Typography>
      {rows.length === 0 && <Typography color="text.secondary">Все заказы закрыты</Typography>}
      {rows.map(o => {
        const isCancelled = o.status === 'Отменён';
        const fiscalBad = !!o.closedAt && !isCancelled && o.fiscal && o.fiscal.status !== 'done';
        return (
          <Box key={o.id} sx={{ display: 'flex', gap: 1, alignItems: 'center', py: 0.75, borderTop: 1, borderColor: 'divider', flexWrap: 'wrap', opacity: isCancelled ? 0.6 : 1 }}>
            <ButtonBase onClick={() => setSelectedOrder(o)} sx={{ display: 'flex', flex: 1, minWidth: 220, gap: 1, alignItems: 'center', textAlign: 'left', justifyContent: 'flex-start', borderRadius: 1 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontWeight: 700 }}>
                #{o.id} · {o.deliveryType} · {money(o.total)}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {time(o.createdAt)} · {o.customerName}
                {o.paymentMethod === 'online' ? ' · оплачен онлайн' : o.closedAt ? ` · ${payLabel(o.paymentMethod)}` : ''}
                {o.closedAt ? ` · закрыл ${o.closedBy ?? '—'} в ${time(o.closedAt)}` : ''}
                {o.closedAt && o.fiscal?.status === 'done' && o.fiscal.kind === 'sell' ? ` · чек ФД ${o.fiscal.fiscalDocumentNumber ?? '—'}` : ''}
              </Typography>
              {o.pendingVoids > 0 && <Typography variant="body2" color="warning.main">Отмена ждёт подтверждения кухни: {o.pendingVoids}</Typography>}
              {fiscalBad && <Typography variant="body2" color="error.main">Чек не пробит: {o.fiscal?.error ?? 'касса не ответила'}</Typography>}
            </Box>
            <Chip size="small" color={SITE_STATUS_COLOR[o.status] ?? 'default'} label={o.status} />
            </ButtonBase>
          </Box>
        );
      })}
      <Dialog open={!!selectedOrder} onClose={() => setSelectedOrder(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Заказ с сайта № {selectedOrder?.id}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {selectedOrder && <>
            <Typography>{selectedOrder.status} · {money(selectedOrder.total)} · {selectedOrder.paymentMethod === 'online' ? 'онлайн' : payLabel(selectedOrder.paymentMethod)}</Typography>
            <Typography variant="body2" color="text.secondary">{selectedOrder.customerName} · {selectedOrder.phone || 'телефон не указан'} · {selectedOrder.address}</Typography>
            {selectedOrder.items.map((item, index) => <Typography key={index} variant="body2">{item.quantity} × {item.name}{item.addons.length ? ` + ${item.addons.map(a => a.addonName).join(', ')}` : ''}</Typography>)}
            {selectedOrder.pendingVoids > 0 && <Alert severity="warning">Отмена ждёт подтверждения кухни: {selectedOrder.pendingVoids}</Alert>}
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', pt: 1 }}>
              {selectedOrder.status !== 'Отменён' && <Button onClick={() => void printPrecheck(selectedOrder)} disabled={precheck.isPending}>Печать предчека</Button>}
              {selectedOrder.closedAt && selectedOrder.paymentStatus === 'paid' && ['cash', 'card'].includes(selectedOrder.paymentMethod) && selectedOrder.status !== 'Отменён' &&
                <Button onClick={() => { setChangingPayment(selectedOrder); setSelectedOrder(null); }}>Сменить оплату</Button>}
              {selectedOrder.closedAt && selectedOrder.paymentStatus === 'paid' && ['cash', 'card'].includes(selectedOrder.paymentMethod) && selectedOrder.status !== 'Отменён' && selectedOrder.pendingVoids === 0 &&
                <Button onClick={() => { editOrder(selectedOrder); setSelectedOrder(null); }}>Редактировать заказ</Button>}
              {!!selectedOrder.closedAt && !!selectedOrder.fiscal && selectedOrder.fiscal.status !== 'done' && selectedOrder.status !== 'Отменён' &&
                <Button onClick={() => void retry(selectedOrder)} disabled={fiscal.isPending}>{selectedOrder.fiscal.status === 'processing' ? 'Проверить чек' : 'Пробить чек'}</Button>}
              {selectedOrder.canClose && <Button variant="contained" color="secondary" onClick={() => { setClosing(selectedOrder); setSelectedOrder(null); }}>Закрыть заказ</Button>}
              {selectedOrder.status !== 'Отменён' && selectedOrder.pendingVoids === 0 &&
                <Button color="error" onClick={() => { setCancelling(selectedOrder); setSelectedOrder(null); }}>{selectedOrder.closedAt ? 'Возврат и отмена' : 'Отменить заказ'}</Button>}
            </Box>
          </>}
        </DialogContent>
        <DialogActions><Button onClick={() => setSelectedOrder(null)}>Закрыть</Button></DialogActions>
      </Dialog>
      {closing && <CloseSiteDialog order={closing} onClose={() => setClosing(null)} onDone={t => { setClosing(null); setToast(t); }} />}
      <PosDraftDialogs editing={editing} paying={null} onCloseEdit={() => setEditing(null)} onClosePay={() => {}}
        onPayment={() => {}} onEditDone={r => {
          setEditing(null);
          setToast(`Заказ #${r.id} изменён${r.returned ? ' · старый чек возвращён' : ''}${r.fiscal?.status === 'done' ? ` · новый чек ФД ${r.fiscal.fiscalDocumentNumber ?? '—'}` : r.fiscal?.status === 'error' ? ` · новый чек не пробит: ${r.fiscal.error ?? 'ошибка кассы'}` : ''}`);
        }} />
      {changingPayment && <ChangeOrderPaymentDialog orderId={changingPayment.id} currentMethod={changingPayment.paymentMethod}
        onClose={() => setChangingPayment(null)} onDone={t => { setChangingPayment(null); setToast(t); }} />}
      {cancelling && (
        <CancelAllDialog title={`${cancelling.closedAt ? 'Вернуть и отменить' : 'Отменить'} заказ #${cancelling.id}`}
          warning={[
            cancelling.closedAt && cancelling.fiscal?.sold ? `Чек уже пробит — сначала уйдёт чек возврата на ${money(cancelling.total)}.` : '',
            cancelling.paymentMethod === 'online' ? 'Онлайн-оплата вернётся гостю через ЮKassa, когда заказ отменится.' : '',
            cancelling.closedAt && cancelling.paymentStatus === 'paid' && ['cash', 'card'].includes(cancelling.paymentMethod) ? `Деньги нужно фактически вернуть гостю ${cancelling.paymentMethod === 'card' ? 'через терминал' : 'наличными'}.` : '',
          ].filter(Boolean).join(' ') || undefined}
          onClose={() => setCancelling(null)}
          onSubmit={reason => cancel.mutateAsync({ id: cancelling.id, reason })}
          onDone={r => { setToast(`Заказ #${cancelling.id}: ${cancelText(r, 'Заказ')}`); setCancelling(null); }} />
      )}
      <Snackbar open={!!toast} autoHideDuration={7000} onClose={() => setToast('')} message={toast} anchorOrigin={{ vertical: 'top', horizontal: 'center' }} />
    </Paper>
  );
};

const ShiftDetailsView: React.FC<{ id: number }> = ({ id }) => {
  const navigate = useNavigate();
  const { data, isLoading, error } = useShiftDetails(id);
  const giveBack = useReturnCheckFiscal();
  const [note, setNote] = React.useState<{ id: number; ok: boolean; text: string } | null>(null);
  const cancelCheck = useCancelCheckAll();
  const cancelSiteOrder = useCancelSiteOrder();
  const [changingPayment, setChangingPayment] = React.useState<NonNullable<ShiftDetails['orders']>[number] | null>(null);
  const [refundingPos, setRefundingPos] = React.useState<NonNullable<ShiftDetails['orders']>[number] | null>(null);
  const [returningSite, setReturningSite] = React.useState<NonNullable<ShiftDetails['orders']>[number] | null>(null);
  const [selectedOrder, setSelectedOrder] = React.useState<NonNullable<ShiftDetails['orders']>[number] | null>(null);
  const [selectedCheck, setSelectedCheck] = React.useState<ShiftDetails['checks'][number] | null>(null);
  const [actionToast, setActionToast] = React.useState('');
  const [cancelling, setCancelling] = React.useState<number | null>(null);
  const doReturn = async (checkId: number) => {
    setNote(null);
    try {
      const r = await giveBack.mutateAsync(checkId);
      setNote({ id: checkId, ok: r.status === 'done', text: r.status === 'done' ? `Чек возврата пробит · ФД ${r.fiscalDocumentNumber ?? '—'}` : r.error ?? 'Касса ещё не ответила' });
      setSelectedCheck(null);
    } catch (e) { setNote({ id: checkId, ok: false, text: apiError(e) }); }
  };
  if (isLoading) return <Box sx={{ display: 'grid', placeItems: 'center', py: 3 }}><CircularProgress size={28} /></Box>;
  if (error || !data) return <Alert severity="error">{apiError(error, 'Не удалось загрузить смену')}</Alert>;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1 }}>
      {cancelling != null && (
        <CancelAllDialog title="Отменить весь счёт"
          onClose={() => setCancelling(null)}
          onSubmit={reason => cancelCheck.mutateAsync({ checkId: cancelling, reason })}
          onDone={r => { setCancelling(null); setNote({ id: cancelling, ok: true, text: cancelText(r, 'Счёт') }); }} />
      )}
      {changingPayment && <ChangeOrderPaymentDialog orderId={changingPayment.id} currentMethod={changingPayment.paymentMethod}
        onClose={() => setChangingPayment(null)} onDone={t => { setChangingPayment(null); setActionToast(t); }} />}
      {refundingPos && <RefundPosOrderDialog orderId={refundingPos.id}
        onClose={() => setRefundingPos(null)} onDone={t => { setRefundingPos(null); setActionToast(t); }} />}
      {returningSite && <CancelAllDialog title={`Вернуть и отменить заказ #${returningSite.id}`}
        warning={[
          returningSite.paymentMethod === 'online' ? 'После отмены запрос на возврат оплаты уйдёт в ЮKassa.' : 'Деньги нужно фактически вернуть гостю наличными или через терминал.',
          returningSite.fiscal?.status === 'done' ? 'Также будет пробит чек возврата.' : '',
        ].filter(Boolean).join(' ')}
        onClose={() => setReturningSite(null)}
        onSubmit={reason => cancelSiteOrder.mutateAsync({ id: returningSite.id, reason })}
        onDone={r => { setReturningSite(null); setActionToast(cancelText(r, 'Заказ')); }} />}
      <Dialog open={!!selectedOrder} onClose={() => setSelectedOrder(null)} maxWidth="sm" fullWidth>
        <DialogTitle>{selectedOrder?.source === 'pos' ? 'Касса' : 'Сайт'} · заказ №{selectedOrder?.id}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {selectedOrder && <>
            <Typography>{selectedOrder.status} · {money(selectedOrder.total)} · {selectedOrder.paymentStatus === 'paid' ? payLabel(selectedOrder.paymentMethod) : selectedOrder.paymentStatus === 'refunded' ? 'оплата возвращена' : 'ожидает оплаты'}</Typography>
            <Typography variant="body2" color="text.secondary">{selectedOrder.customerName} · {selectedOrder.deliveryType} · {time(selectedOrder.closedAt ?? selectedOrder.paidAt ?? selectedOrder.createdAt)}</Typography>
            {selectedOrder.items.map((item, index) => <Typography key={index} variant="body2">{item.quantity} × {item.name}{item.addons.length ? ` + ${item.addons.join(', ')}` : ''}</Typography>)}
            <Typography variant="body2" color="text.secondary">{selectedOrder.fiscalReturn?.status === 'done' ? `Чек возврата ФД ${selectedOrder.fiscalReturn.fiscalDocumentNumber ?? '—'}` : selectedOrder.fiscal?.status === 'done' ? `Чек продажи ФД ${selectedOrder.fiscal.fiscalDocumentNumber ?? '—'}` : ''}</Typography>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', pt: 1 }}>
              {selectedOrder.paymentStatus === 'paid' && !selectedOrder.refunded && ['cash', 'card'].includes(selectedOrder.paymentMethod) && selectedOrder.status !== 'Отменён' &&
                <Button onClick={() => { setChangingPayment(selectedOrder); setSelectedOrder(null); }}>Сменить оплату</Button>}
              {selectedOrder.source === 'pos' && selectedOrder.paymentStatus === 'paid' && !selectedOrder.refunded &&
                <Button color="error" onClick={() => { setRefundingPos(selectedOrder); setSelectedOrder(null); }}>Возврат</Button>}
              {selectedOrder.source === 'online' && !selectedOrder.refunded && selectedOrder.status !== 'Отменён' &&
                <Button color="error" onClick={() => { setReturningSite(selectedOrder); setSelectedOrder(null); }}>{selectedOrder.paymentStatus === 'paid' ? 'Возврат и отмена' : 'Отменить'}</Button>}
            </Box>
          </>}
        </DialogContent>
        <DialogActions><Button onClick={() => setSelectedOrder(null)}>Закрыть</Button></DialogActions>
      </Dialog>
      <Dialog open={!!selectedCheck} onClose={() => setSelectedCheck(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Счёт {selectedCheck?.table ? `· стол ${selectedCheck.table}` : ''}{selectedCheck?.label ? ` · ${selectedCheck.label}` : ''}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {selectedCheck && <>
            <Typography>{STATUS[selectedCheck.status].text} · {money(selectedCheck.total)}{selectedCheck.paymentMethod ? ` · ${payLabel(selectedCheck.paymentMethod)}` : ''}</Typography>
            <Typography variant="body2" color="text.secondary">{selectedCheck.waiter ?? '—'} · открыт {time(selectedCheck.openedAt)}{selectedCheck.closedAt ? ` · закрыт ${time(selectedCheck.closedAt)}` : ''}</Typography>
            {selectedCheck.refunded && <Alert severity="warning">По счёту уже зарегистрирован возврат.</Alert>}
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', pt: 1 }}>
              <Button onClick={() => { navigate(`/waiter/${selectedCheck.id}`, { state: { from: '/admin/shifts' } }); setSelectedCheck(null); }}>Открыть счёт</Button>
              {selectedCheck.fiscal?.status === 'done' && selectedCheck.fiscalReturn?.status !== 'done' && !selectedCheck.refunded &&
                <Button color="error" disabled={giveBack.isPending} onClick={() => void doReturn(selectedCheck.id)}>Пробить возврат</Button>}
              {selectedCheck.status === 'open' &&
                <Button color="error" onClick={() => { setCancelling(selectedCheck.id); setSelectedCheck(null); }}>Отменить счёт</Button>}
            </Box>
            {selectedCheck.fiscal?.status === 'done' && !selectedCheck.refunded &&
              <Alert severity="warning">Перед возвратом убедитесь, что деньги гостю действительно возвращены. Будет пробит фискальный чек возврата на {money(selectedCheck.total)}.</Alert>}
          </>}
        </DialogContent>
        <DialogActions><Button onClick={() => setSelectedCheck(null)}>Закрыть</Button></DialogActions>
      </Dialog>
      {data.waiters.length > 0 && (
        <Box>
          <Typography variant="overline" color="text.secondary">Официанты</Typography>
          {data.waiters.map(w => (
            <Box key={w.id} sx={{ display: 'flex', gap: 1, alignItems: 'baseline', py: 0.25 }}>
              <Typography sx={{ fontWeight: 700, flex: 1 }}>{w.name ?? `Сотрудник #${w.userId}`}</Typography>
              <Typography variant="body2" color="text.secondary">{time(w.openedAt)}–{w.closedAt ? time(w.closedAt) : 'сейчас'}{w.approvedBy ? ` · подтв. ${w.approvedBy}` : ''}</Typography>
              <Typography variant="body2" color="text.secondary">{w.checks} сч.</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700, minWidth: 80, textAlign: 'right' }}>{money(w.revenue)}</Typography>
            </Box>
          ))}
        </Box>
      )}
      {data.banquets && data.banquets.length > 0 && (
        <Box>
          <Typography variant="overline" color="text.secondary">Банкеты</Typography>
          {data.banquets.map(b => (
            <ButtonBase key={b.id} onClick={() => navigate(`/admin/banquets/${b.id}`)}
              sx={{ display: 'flex', width: '100%', textAlign: 'left', gap: 1, alignItems: 'center', py: 0.75, borderTop: 1, borderColor: 'divider', flexWrap: 'wrap' }}>
              <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
                <Typography sx={{ fontWeight: 700 }} noWrap>Банкет №{b.id} · {b.customerName}</Typography>
                <Typography variant="caption" color="text.secondary">
                  {b.closedAt ? `закрыт ${time(b.closedAt)}` : ''}{b.closedBy ? `, ${b.closedBy}` : ''}
                  {[b.prepaid ? `предоплата ${money(b.prepaid)}` : '', b.cash ? `Наличные(АТОЛ) ${money(b.cash)}` : '', b.card ? `Карта ${money(b.card)}` : ''].filter(Boolean).map(x => ` · ${x}`).join('')}
                </Typography>
              </Box>
              <Typography sx={{ fontWeight: 700, minWidth: 80, textAlign: 'right' }}>{money(b.total)}</Typography>
            </ButtonBase>
          ))}
          {data.banquetMoney && (data.banquetMoney.cash > 0 || data.banquetMoney.card > 0) && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
              Деньги по банкетам за смену (с предоплатами): нал {money(data.banquetMoney.cash)} · карта {money(data.banquetMoney.card)} — уже в итогах смены
            </Typography>
          )}
        </Box>
      )}
      {data.orders && data.orders.length > 0 && (
        <Box>
          <Typography variant="overline" color="text.secondary">Касса и сайт</Typography>
          {data.orders.map(o => {
            const returned = o.refunded || o.paymentStatus === 'refunded';
            const fiscal = o.fiscalReturn?.status === 'done' && o.fiscal?.status === 'done'
              ? `смена оплаты: возврат ФД ${o.fiscalReturn.fiscalDocumentNumber ?? '—'}, новый ФД ${o.fiscal.fiscalDocumentNumber ?? '—'}`
              : o.fiscalReturn?.status === 'done' ? `возврат · ФД ${o.fiscalReturn.fiscalDocumentNumber ?? '—'}`
              : o.fiscal?.status === 'done' ? `ФД ${o.fiscal.fiscalDocumentNumber ?? '—'}`
                : o.fiscal?.status === 'error' ? `чек не пробит: ${o.fiscal.error ?? 'ошибка кассы'}`
                  : o.fiscal?.status === 'processing' ? 'кассовый чек печатается' : '';
            const paid = o.paymentStatus === 'paid';
            const title = o.source === 'pos' ? 'Касса' : o.source === 'online' ? 'Сайт' : o.source;
            const products = o.items.map(i => `${i.name}${i.quantity > 1 ? ` × ${i.quantity}` : ''}${i.addons.length ? ` + ${i.addons.join(', ')}` : ''}`).join(', ');
            return (
              <ButtonBase key={`${o.source}-${o.id}`} onClick={() => setSelectedOrder(o)} sx={{ display: 'flex', width: '100%', gap: 1, alignItems: 'center', py: 0.75, borderTop: 1, borderColor: 'divider', flexWrap: 'wrap', textAlign: 'left' }}>
                <Box sx={{ flex: 1, minWidth: 220 }}>
                  <Typography sx={{ fontWeight: 700 }}>{title} · заказ #{o.id} · {o.deliveryType}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {time(o.closedAt ?? o.paidAt ?? o.createdAt)} · {o.customerName}
                    {o.cashier ? ` · кассир: ${o.cashier}` : ''}
                    {paid ? ` · ${o.paymentMethod === 'online' ? 'онлайн' : payLabel(o.paymentMethod)}` : returned ? ' · оплата возвращена' : ' · ожидает оплаты'}
                    {fiscal ? ` · ${fiscal}` : ''}
                  </Typography>
                  {products && <Typography variant="caption" color="text.secondary">{products}</Typography>}
                </Box>
                <Chip size="small" color={returned ? 'warning' : paid ? 'success' : o.status === 'Отменён' ? 'default' : 'warning'}
                  label={returned ? 'Возврат' : paid ? 'Оплачен' : o.status === 'Отменён' ? 'Отменён' : 'Не оплачен'} />
                <Typography sx={{ fontWeight: 700, minWidth: 80, textAlign: 'right', textDecoration: returned ? 'line-through' : undefined, color: returned ? 'text.secondary' : undefined }}>
                  {money(o.total)}
                </Typography>
              </ButtonBase>
            );
          })}
        </Box>
      )}
      <Box>
        <Typography variant="overline" color="text.secondary">Счета зала</Typography>
        {data.checks.length === 0 && !data.orders?.length && <Typography color="text.secondary">Счетов и заказов в эту смену не было</Typography>}
        {data.checks.map(c => {
          const sold = c.fiscal?.status === 'done';
          const returned = c.fiscalReturn?.status === 'done';
          const ft = returned ? `возврат · ФД ${c.fiscalReturn?.fiscalDocumentNumber ?? '—'}` : fiscalText(c.fiscal);
          return (
            <Box key={c.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, borderRadius: '10px', '&:hover': { bgcolor: 'action.hover' } }}>
              <ButtonBase onClick={() => setSelectedCheck(c)}
                sx={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 1, flex: 1, minWidth: 0, textAlign: 'left', alignItems: 'center', py: 0.75, px: 1, borderRadius: '10px' }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 700 }} noWrap>
                    Стол {c.table}{c.orderIds?.length ? ` · ${c.orderIds.length > 1 ? 'Заказы' : 'Заказ'} ${c.orderIds.map(o => `#${o}`).join(', ')}` : c.label ? ` · ${c.label}` : ''}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" noWrap>
                    {c.waiter ?? '—'} · {time(c.openedAt)}{c.closedAt ? `–${time(c.closedAt)}` : ''}
                    {c.paymentMethod ? ` · ${payLabel(c.paymentMethod)}` : ''}
                    {c.paymentWas && <Box component="span" sx={{ color: 'warning.main' }}> · исправлено с «{payLabel(c.paymentWas)}»{c.paymentChangedBy ? `, ${c.paymentChangedBy}` : ''}{c.paymentChangedAt ? ` ${time(c.paymentChangedAt)}` : ''}</Box>}
                    {c.refunded && <Box component="span" sx={{ color: 'warning.main' }}> · возврат{c.refundedBy ? `, ${c.refundedBy}` : ''}{c.refundedAt ? ` ${time(c.refundedAt)}` : ''}</Box>}
                    {ft && <Box component="span" sx={{ color: sold || returned ? 'text.secondary' : 'error.main' }}> · кассовый чек: {ft}</Box>}
                  </Typography>
                  {note?.id === c.id && <Typography variant="body2" color={note.ok ? 'success.main' : 'error.main'}>{note.text}</Typography>}
                </Box>
                {c.refunded ? <Chip size="small" color="warning" label="Возврат" /> : <Chip size="small" color={STATUS[c.status].color} label={STATUS[c.status].text} />}
                <Typography sx={{ fontWeight: 700, minWidth: 80, textAlign: 'right', textDecoration: c.refunded ? 'line-through' : undefined, color: c.refunded ? 'text.secondary' : undefined }}>{money(c.total)}</Typography>
              </ButtonBase>
            </Box>
          );
        })}
      </Box>
      <Snackbar open={!!actionToast} autoHideDuration={8000} onClose={() => setActionToast('')} message={actionToast} anchorOrigin={{ vertical: 'top', horizontal: 'center' }} />
    </Box>
  );
};

const ShiftCard: React.FC<{ s: ShiftRow; open: boolean; onToggle: () => void }> = ({ s, open, onToggle }) => (
  <Paper variant="outlined" sx={{ borderRadius: '16px', p: 2 }}>
    <ButtonBase onClick={onToggle} sx={{ width: '100%', textAlign: 'left', display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
      <Box sx={{ flex: 1, minWidth: 180 }}>
        <Typography sx={{ fontWeight: 800 }}>{day(s.businessDate)}</Typography>
        <Typography variant="body2" color="text.secondary">
          {time(s.openedAt)}–{s.closedAt ? time(s.closedAt) : 'открыта'} · открыл {s.openedBy ?? '—'}{s.closedBy ? `, закрыл ${s.closedBy}` : ''}
        </Typography>
      </Box>
      {!s.closedAt && <Chip size="small" color="warning" label="идёт" />}
      <Box sx={{ textAlign: 'right' }}>
        <Typography sx={{ fontWeight: 800 }}>{money(s.revenue)}</Typography>
        <Typography variant="body2" color="text.secondary">
          {s.checks} сч.{s.banquets ? ` · банкетов ${s.banquets}` : ''} · Нал(А) {money(s.cash)} · карта {money(s.card)}{s.online ? ` · онлайн ${money(s.online)}` : ''}{s.refunds ? ` · возвраты ${money(s.refunds)}` : ''}{s.openChecks ? ` · открыто ${s.openChecks}` : ''}
        </Typography>
      </Box>
      <ExpandIcon sx={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }} />
    </ButtonBase>
    <Collapse in={open} unmountOnExit><ShiftDetailsView id={s.id} /></Collapse>
  </Paper>
);

/** Смены заведения: открыть/закрыть сегодняшнюю, история смен со всеми чеками */
const ShiftsPage: React.FC = () => {
  const can = useCan();
  const seesAll = can(P.ChecksAll);
  const today = todayMsk();
  const [from, setFrom] = React.useState(addDays(today, -13));
  const [to, setTo] = React.useState(today);
  // Раскрытая смена запоминается, чтобы после возврата из счёта она осталась открытой
  const [openId, setOpenIdState] = React.useState<number | null>(() => {
    try { const v = sessionStorage.getItem('shifts-open'); return v ? Number(v) : null; } catch { return null; }
  });
  const setOpenId = (id: number | null) => {
    setOpenIdState(id);
    try { if (id == null) sessionStorage.removeItem('shifts-open'); else sessionStorage.setItem('shifts-open', String(id)); } catch { /* ignore */ }
  };
  const { data: current } = useShiftCurrent();
  const { data: shifts, isLoading, error } = useShifts(from, to);

  return (
    <Box sx={{ maxWidth: 1000, mx: 'auto', p: { xs: 2, md: 3 }, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography variant="h4" sx={{ fontWeight: 800, flex: 1 }}>Смены и счета</Typography>
        {current?.canApprove && (
          <PushButton title="Уведомления о запросах на смену"
            text="Официант нажал «Начать мою смену» — на это устройство придёт уведомление, даже если сайт закрыт. Нажмите на него, чтобы подтвердить смену."
            hint="Включите уведомления — узнаете, когда официант просит открыть смену" />
        )}
      </Box>

      {current && <ShiftBar shift={current} hideMine />}
      {(seesAll || can(P.Pos)) && current?.unfiscalized != null && <UnfinishedReceipts />}
      {seesAll && <SiteOrdersPanel />}
      {current?.venue && current.waiters && (
        <Paper variant="outlined" sx={{ borderRadius: '16px', p: 2 }}>
          <Typography sx={{ fontWeight: 700, mb: 0.5 }}>
            Сейчас на смене {current.waiters.length ? '' : '— никого'}
          </Typography>
          {current.waiters.map(w => (
            <Typography key={w.id} variant="body2">
              {w.name ?? `Сотрудник #${w.userId}`} · с {time(w.openedAt)}{w.approvedBy ? ` · подтвердил(а) ${w.approvedBy}` : ''}{w.openChecks ? ` · открытых счетов: ${w.openChecks}` : ''}
            </Typography>
          ))}
        </Paper>
      )}

      {seesAll && (
        <>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: '1fr 180px 180px' }, gap: 1.5, alignItems: 'center' }}>
            <Typography sx={{ fontWeight: 700, gridColumn: { xs: '1 / -1', sm: 'auto' } }}>История смен</Typography>
            <TextField type="date" size="small" label="С" value={from} onChange={e => setFrom(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
            <TextField type="date" size="small" label="По" value={to} onChange={e => setTo(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
          </Box>
          {error && <Alert severity="error">{apiError(error, 'Не удалось загрузить смены')}</Alert>}
          {isLoading && <Box sx={{ display: 'grid', placeItems: 'center', py: 4 }}><CircularProgress /></Box>}
          {shifts?.length === 0 && <Typography color="text.secondary" sx={{ textAlign: 'center', py: 4 }}>За эти дни смен не было</Typography>}
          {shifts?.map(s => <ShiftCard key={s.id} s={s} open={openId === s.id} onToggle={() => setOpenId(openId === s.id ? null : s.id)} />)}
        </>
      )}
    </Box>
  );
};

export default ShiftsPage;
