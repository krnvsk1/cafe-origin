import * as React from 'react';
import {
  Box, Typography, Button, ButtonBase, TextField, ToggleButtonGroup, ToggleButton, IconButton, Chip,
  CircularProgress, Alert, Dialog, DialogContent, DialogActions, Switch, FormControlLabel, Drawer, Collapse, Badge,
  useMediaQuery, useTheme, Snackbar, Menu, MenuItem, Checkbox,
} from '@mui/material';
import {
  Add as AddIcon, Remove as RemoveIcon, DeleteOutline as DeleteIcon,
  ReceiptLongOutlined as ReceiptIcon, CheckCircleRounded as CheckIcon, PersonOutline as PersonIcon,
  ExpandMore as ExpandMoreIcon, ExpandLess as ExpandLessIcon, KeyboardArrowDown as ArrowDownIcon,
  PrintOutlined as PrintIcon,
} from '@mui/icons-material';
import {
  useCreatePosOrder, usePayPosOrder, usePosOrders, usePosSummary, useSetOrderStatus, lookupPosCustomer,
  printPosPrecheck, type PosOrder, type PosPaymentResult,
} from '../api/pos';
import { apiError } from '../api/inventory';
import { useQueryClient } from '@tanstack/react-query';
import { useChangeShiftOrderPayment, useRefundPosOrder } from '../api/waiter';
import {
  useFiscalState, fiscalShift, fiscalSell, fiscalReturn, SHIFT_TEXT,
} from '../api/fiscal';
import ProductModal from '../components/ProductModal';
import DiscountDialog from '../components/DiscountDialog';
import { discountOf, type DiscountType } from '../utils/discount';
import { useCan, P } from '../auth/permissions';
import FullscreenButton from '../components/FullscreenButton';
import { useIsFullscreen, useWorkScreen } from '../hooks/useFullscreen';
import type { Dish, SelectedAddon } from '../types';
import PosDraftDialogs from './PosDraftDialogs';
import PosMenu from '../components/PosMenu';
import { tokens } from '../theme';
import { isWeightedDish, priceForWeight, weightLabel } from '../utils/weight';
import { allowedOrderTypes, isAllowedFor, describeOrderTypes } from '../utils/orderTypes';
import { useRestaurantSettings } from '../api/hooks';

interface TicketLine {
  key: string;
  dishId: number;
  title: string;
  variant: string | null;
  unitPrice: number;
  quantity: number;
  addons: SelectedAddon[];
  comment: string;
  /** Где можно продать (null — везде), например пиво — только в зале */
  allowed: string[] | null;
  /** Вес весового блюда, г (unitPrice — уже за этот вес) */
  weight?: number;
}

const money = (v: number) => `${Math.round(v * 100) / 100} ₽`.replace('.', ',');
const orderCountText = (count: number) => {
  const tens = count % 100;
  const units = count % 10;
  const word = tens >= 11 && tens <= 14 ? 'заказов' : units === 1 ? 'заказ' : units >= 2 && units <= 4 ? 'заказа' : 'заказов';
  return `${count} ${word}`;
};
const lineTotal = (l: TicketLine) => (l.unitPrice + l.addons.reduce((s, a) => s + a.price * a.quantity, 0)) * l.quantity;
const lineKey = (id: number, addons: SelectedAddon[], comment: string, weight?: number) =>
  `${id}|${weight ?? ''}|${addons.map(a => `${a.addonId}x${a.quantity}`).sort().join(',')}|${comment}`;

/** Есть ли у позиции добавки (тогда нужно окно выбора) */
const hasAddons = (s: Dish) => ((s as unknown as { addons?: unknown[] }).addons?.length ?? 0) > 0;

const STATUS_COLORS: Record<string, string> = {
  'Новый': '#2563EB',
  'Принят': '#C77700',
  'Готовится': '#C77700',
  'Готов': tokens.herb,
  'Выполнен': '#7B776F',
  'Отменён': tokens.chili,
};

// ============ Меню кассы ============

// ============ Чек ============

// Строка чека считается скрытой, если ниже видимой области осталось больше этого
const HIDDEN_LINE_EPSILON_PX = 4;
// Кнопка «ещё N поз.» прокручивает чек на такую долю его высоты
const SCROLL_PAGE_SHARE = 0.8;

/** Сколько строк в прокручиваемом блоке скрыто ниже видимой области (пересчёт при прокрутке, изменении размера и строк) */
const useHiddenBelow = (deps: unknown) => {
  const ref = React.useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = React.useState(0);

  const update = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const visibleBottom = el.scrollTop + el.clientHeight + HIDDEN_LINE_EPSILON_PX;
    const rows = Array.from(el.children) as HTMLElement[];
    setHidden(rows.filter(row => row.offsetTop + row.offsetHeight > visibleBottom).length);
  }, []);

  React.useEffect(() => {
    update();
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [update, deps]);

  const scrollDown = () => ref.current?.scrollBy({ top: ref.current.clientHeight * SCROLL_PAGE_SHARE, behavior: 'smooth' });

  return { ref, hidden, update, scrollDown };
};

const Ticket: React.FC<{
  lines: TicketLine[];
  onChange: (lines: TicketLine[]) => void;
  onDone: (orderId: number, payment?: PosPaymentResult) => void;
}> = ({ lines, onChange, onDone }) => {
  const theme = useTheme();
  const t = tokens[theme.palette.mode];
  const create = useCreatePosOrder();
  const payOrder = usePayPosOrder();
  const { data: settings } = useRestaurantSettings();
  const [orderType, setOrderType] = React.useState<'В зале' | 'Самовывоз'>('В зале');
  const [sendToKitchen, setSendToKitchen] = React.useState(true);
  const kitchenEnabled = settings?.serviceModes?.kitchenEnabled !== false;
  const [createdForPayment, setCreatedForPayment] = React.useState<{ id: number; total: number } | null>(null);
  const [payment, setPayment] = React.useState<'cash' | 'card'>('card');
  const [cashReceived, setCashReceived] = React.useState('');
  const [showGuest, setShowGuest] = React.useState(false);
  const [phone, setPhone] = React.useState('');
  const [name, setName] = React.useState('');
  const [guest, setGuest] = React.useState<{ found: boolean; name?: string; points?: number } | null>(null);
  const [comment, setComment] = React.useState('');
  const [error, setError] = React.useState('');
  // Скидка (право «Скидки»)
  const canDiscount = useCan()(P.Discounts);
  const [disc, setDisc] = React.useState<{ type: DiscountType; value: number } | null>(null);
  const [discOpen, setDiscOpen] = React.useState(false);

  const more = useHiddenBelow(lines);

  const full = lines.reduce((s, l) => s + lineTotal(l), 0);
  const discount = disc ? discountOf(disc.type, disc.value, full) : 0;
  const total = full - discount;
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const blocked = lines.filter(l => !isAllowedFor(l.allowed, orderType));

  React.useEffect(() => {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) { setGuest(null); return; }
    const id = setTimeout(() => {
      lookupPosCustomer(phone).then(r => {
        setGuest(r);
        if (r.found && r.name && !name) setName(r.name);
      }).catch(() => setGuest(null));
    }, 400);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  const setQty = (key: string, delta: number) =>
    onChange(lines.flatMap(l => (l.key !== key ? [l] : l.quantity + delta <= 0 ? [] : [{ ...l, quantity: l.quantity + delta }])));

  const reset = () => {
    setPhone(''); setName(''); setGuest(null); setComment(''); setShowGuest(false); setError(''); setDisc(null);
  };

  const submit = async (payImmediately: boolean) => {
    setError('');
    if (lines.length === 0) return;
    try {
      const res = await create.mutateAsync({
        items: lines.map(l => ({
          dishId: l.dishId,
          quantity: l.quantity,
          weight: l.weight,
          addons: l.addons.map(a => ({ addonId: a.addonId, quantity: a.quantity })),
          comment: l.comment || undefined,
        })),
        orderType,
        // Заказ создаётся неоплаченным; способ оплаты выбирается только при подтверждении расчёта.
        paymentMethod: 'cash',
        sendToKitchen: kitchenEnabled && sendToKitchen,
        customerName: name.trim() || null,
        phone: phone.trim() || null,
        comment: comment.trim() || null,
        discountType: disc?.type ?? null,
        discountValue: disc?.value ?? null,
      });
      if (payImmediately) {
        setCreatedForPayment({ id: res.id, total: res.total });
        setPayment('card');
        setCashReceived('');
      } else {
        onDone(res.id);
      }
      reset();
    } catch (e) {
      setError(apiError(e));
    }
  };

  const payCreatedOrder = async () => {
    if (!createdForPayment) return;
    setError('');
    try {
      const result = await payOrder.mutateAsync({
        id: createdForPayment.id,
        paymentMethod: payment,
        cashReceived: payment === 'cash' && cashReceived ? Number(cashReceived.replace(',', '.')) : null,
      });
      const id = createdForPayment.id;
      setCreatedForPayment(null);
      onDone(id, result);
    } catch (e) { setError(apiError(e)); }
  };

  const leaveUnpaid = () => {
    if (!createdForPayment) return;
    const id = createdForPayment.id;
    setCreatedForPayment(null);
    setError('');
    onDone(id);
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', px: 2, pt: 2, pb: 1 }}>
        <Typography sx={{ fontWeight: 800, fontSize: '1.25rem', flex: 1 }}>Чек</Typography>
        {lines.length > 0 && (
          <Button size="small" onClick={() => onChange([])} sx={{ color: 'text.secondary' }}>Очистить</Button>
        )}
      </Box>

      <Box sx={{ flex: 1, minHeight: 80, position: 'relative', display: 'flex', flexDirection: 'column' }}>
      {/* position: relative — чтобы offsetTop строк считался от начала списка */}
      <Box ref={more.ref} onScroll={more.update} sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 2, position: 'relative' }}>
        {lines.length === 0 ? (
          <Box sx={{ textAlign: 'center', color: 'text.secondary', py: 5 }}>
            <ReceiptIcon sx={{ fontSize: 40, mb: 1 }} />
            <Typography>Нажмите на блюдо, чтобы добавить его в чек</Typography>
          </Box>
        ) : lines.map(l => (
          <Box key={l.key} sx={{ py: 1.25, borderTop: '1px solid', borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontWeight: 600, lineHeight: 1.3 }}>
                  {l.title}{l.variant ? <Box component="span" sx={{ color: 'text.secondary', fontWeight: 500 }}> · {l.variant}</Box> : null}
                </Typography>
                {l.addons.length > 0 && (
                  <Typography variant="body2" color="text.secondary">
                    {l.addons.map(a => `${a.addonName}${a.quantity > 1 ? ` ×${a.quantity}` : ''}`).join(', ')}
                  </Typography>
                )}
                {l.comment && <Typography variant="body2" color="text.secondary">«{l.comment}»</Typography>}
              </Box>
              <Typography sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{money(lineTotal(l))}</Typography>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.75 }}>
              <IconButton size="small" aria-label="Меньше" onClick={() => setQty(l.key, -1)} sx={{ bgcolor: t.surfaceMuted }}>
                {l.quantity === 1 ? <DeleteIcon fontSize="small" /> : <RemoveIcon fontSize="small" />}
              </IconButton>
              <Typography sx={{ minWidth: 28, textAlign: 'center', fontWeight: 700 }}>{l.quantity}</Typography>
              <IconButton size="small" aria-label="Больше" onClick={() => setQty(l.key, 1)} sx={{ bgcolor: t.surfaceMuted }}>
                <AddIcon fontSize="small" />
              </IconButton>
            </Box>
          </Box>
        ))}
      </Box>
      {/* Позиции ниже края чека: стрелка, чтобы кассир не пропустил их */}
      {more.hidden > 0 && (
        <Box
          sx={{
            position: 'absolute', left: 0, right: 0, bottom: 0, pt: 4, pb: 1,
            display: 'flex', justifyContent: 'center', pointerEvents: 'none',
            background: `linear-gradient(to bottom, transparent, ${theme.palette.background.paper} 65%)`,
          }}
        >
          <Button
            size="small"
            onClick={more.scrollDown}
            startIcon={<ArrowDownIcon />}
            aria-label={`Ниже ещё ${more.hidden} поз. — прокрутить чек`}
            sx={{
              pointerEvents: 'auto',
              borderRadius: 999,
              px: 1.75,
              fontWeight: 700,
              bgcolor: 'text.primary',
              color: 'background.paper',
              boxShadow: '0 4px 14px rgba(33,32,31,0.25)',
              '&:hover': { bgcolor: 'text.primary', opacity: 0.9 },
              '& .MuiButton-startIcon': { animation: 'pos-more-bounce 1.2s ease-in-out infinite' },
              '@keyframes pos-more-bounce': { '0%, 100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(3px)' } },
            }}
          >
            ещё {more.hidden} поз.
          </Button>
        </Box>
      )}
      </Box>

      {/* Настройки прокручиваются отдельно; действия оплаты остаются на виду */}
      <Box sx={{ px: 2, pt: 1.25, display: 'flex', flexDirection: 'column', gap: 0.75, flex: '0 1 auto', minHeight: 0, maxHeight: '38%', overflowY: 'auto' }}>
        {blocked.length > 0 && (
          <Alert severity="warning">
            {blocked.map(l => l.title).join(', ')} — {describeOrderTypes(blocked[0].allowed ?? [])}. Переключите «В зале» или уберите из чека.
          </Alert>
        )}

        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr', gap: 1 }}>
          <ToggleButtonGroup exclusive size="small" value={orderType} onChange={(_, v) => v && setOrderType(v)} sx={{ display: 'flex', '& .MuiToggleButton-root': { flex: 1 } }}>
            <ToggleButton value="В зале">В зале</ToggleButton>
            <ToggleButton value="Самовывоз">С собой</ToggleButton>
          </ToggleButtonGroup>
        </Box>
        {kitchenEnabled && <FormControlLabel
          control={<Switch checked={sendToKitchen} onChange={e => setSendToKitchen(e.target.checked)} />}
          label="Отправить заказ на кухню"
        />}

        {canDiscount && lines.length > 0 && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Button size="small" onClick={() => setDiscOpen(true)} sx={{ px: 1 }}>{disc ? 'Изменить скидку' : 'Добавить скидку'}</Button>
            {discount > 0 && (
              <Typography variant="body2" color="text.secondary">
                {money(full)} − {money(discount)}{disc?.type === 'percent' ? ` (${disc.value}%)` : ''}
              </Typography>
            )}
          </Box>
        )}
        <DiscountDialog open={discOpen} base={full} type={disc?.type} value={disc?.value} onClose={() => setDiscOpen(false)}
          onSave={(type, value) => setDisc(type && value ? { type, value } : null)} />

        <Button
          size="small"
          onClick={() => setShowGuest(s => !s)}
          startIcon={<PersonIcon />}
          endIcon={showGuest ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          sx={{ alignSelf: 'flex-start', color: 'text.secondary', px: 1 }}
        >
          {guest?.found ? `${guest.name || 'Гость'} · ${guest.points ?? 0} баллов` : 'Гость, комментарий'}
        </Button>
        <Collapse in={showGuest}>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
              <TextField size="small" label="Телефон" value={phone} onChange={e => setPhone(e.target.value)} slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                helperText={guest ? (guest.found ? 'Гость найден — начислим баллы' : 'Не зарегистрирован') : ' '} />
              <TextField size="small" label="Имя" value={name} onChange={e => setName(e.target.value)} helperText=" " />
            </Box>
            <TextField size="small" label="Комментарий для кухни" value={comment} onChange={e => setComment(e.target.value)} />
          </Box>
        </Collapse>
      </Box>

      <Box sx={{ px: 2, pt: 1, pb: 1.5, borderTop: '1px solid', borderColor: 'divider', display: 'flex', flexDirection: 'column', gap: 0.75, flexShrink: 0, bgcolor: 'background.paper' }}>
        {error && <Alert severity="error" onClose={() => setError('')} sx={{ py: 0 }}>{error}</Alert>}
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr', gap: 0.75 }}>
        <Button
          variant="contained"
          color="primary"
          disabled={lines.length === 0 || create.isPending || blocked.length > 0}
          onClick={() => void submit(true)}
          startIcon={create.isPending ? <CircularProgress size={18} color="inherit" /> : undefined}
          sx={{ minHeight: 44, py: 0.75 }}
        >
          {create.isPending ? 'Создаю заказ…' : `Оплатить сразу · ${money(total)}`}
        </Button>
        <Button
          variant="contained"
          color="secondary"
          disabled={lines.length === 0 || create.isPending || blocked.length > 0}
          onClick={() => void submit(false)}
          startIcon={create.isPending ? <CircularProgress size={18} color="inherit" /> : undefined}
          sx={{ minHeight: 40, py: 0.5 }}
        >
          {create.isPending ? 'Создаю заказ…' : `${kitchenEnabled && sendToKitchen ? 'На кухню' : 'Создать предчек'} · оплатить позже`}
        </Button>
        </Box>
        {lines.length > 0 && (
          <Typography variant="caption" color="text.secondary" sx={{ textAlign: 'center', lineHeight: 1.2 }}>
            {count} поз. · {kitchenEnabled && sendToKitchen ? 'на кухню' : 'без кухни'} · {orderType === 'В зале' ? 'в зале' : 'с собой'}
          </Typography>
        )}
      </Box>
      <Dialog open={!!createdForPayment} onClose={leaveUnpaid} maxWidth="xs" fullWidth>
        <DialogContent>
          <Typography sx={{ fontWeight: 800, fontSize: '1.2rem', mb: 1 }}>Оплатить заказ № {createdForPayment?.id}</Typography>
          <Typography sx={{ mb: 2 }}>К оплате: <b>{createdForPayment ? money(createdForPayment.total) : ''}</b></Typography>
          <ToggleButtonGroup exclusive fullWidth value={payment} onChange={(_, value) => value && setPayment(value)}>
            <ToggleButton value="card">Карта</ToggleButton><ToggleButton value="cash">Наличные</ToggleButton>
          </ToggleButtonGroup>
          {payment === 'cash' && <TextField fullWidth sx={{ mt: 2 }} type="number" label="Получено наличными" value={cashReceived}
            onChange={e => setCashReceived(e.target.value)} slotProps={{ htmlInput: { min: 0, inputMode: 'decimal' } }} />}
          {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 3, justifyContent: 'space-between' }}>
          <Button onClick={leaveUnpaid}>Оплатить позже</Button>
          <Button variant="contained" color="secondary" onClick={() => void payCreatedOrder()} disabled={payOrder.isPending ||
            (payment === 'cash' && !!cashReceived && Number(cashReceived.replace(',', '.')) < (createdForPayment?.total ?? 0))}>
            {payOrder.isPending ? 'Провожу оплату…' : 'Подтвердить оплату'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

// ============ Заказы за смену ============

const NEXT_STATUS: Record<string, { status: string; label: string } | undefined> = {
  'Новый': { status: 'Готовится', label: 'На кухню' },
  'Принят': { status: 'Готовится', label: 'Начать готовить' },
  'Готовится': { status: 'Готов', label: 'Готов' },
  'Готов': { status: 'Выполнен', label: 'Выдан' },
};

/** Строка «чек» в карточке заказа смены: пробит / ошибка / возврат, с кнопками */
const FiscalLine: React.FC<{ order: PosOrder; busy: boolean; onPrint: (kind: 'sell' | 'return') => void }> = ({ order: o, busy, onPrint }) => {
  const f = o.fiscal;
  const cancelled = o.status === 'Отменён';
  const returned = f?.kind === 'sellReturn' && f.status === 'done';
  let text: string;
  let color: string;
  if (returned) { text = `Чек возврата пробит${f?.fiscalDocumentNumber ? ` · ФД № ${f.fiscalDocumentNumber}` : ''}`; color = '#7B776F'; }
  else if (o.sold && f?.kind === 'sellReturn') { text = `Чек возврата не пробит${f.error ? `: ${f.error}` : ''}`; color = tokens.chili; }
  else if (o.sold) { text = `Чек пробит${f?.kind === 'sell' && f.fiscalDocumentNumber ? ` · ФД № ${f.fiscalDocumentNumber}` : ''}`; color = tokens.herb; }
  else if (f?.status === 'processing') { text = 'Чек печатается…'; color = '#C77700'; }
  else if (f) { text = `Чек не пробит${f.error ? `: ${f.error}` : ''}`; color = tokens.chili; }
  else { text = 'Чек не пробивался'; color = '#7B776F'; }

  const action = !o.sold && !cancelled ? { kind: 'sell' as const, label: f?.status === 'processing' ? 'Проверить' : 'Пробить чек' }
    : o.sold && !returned && cancelled ? { kind: 'return' as const, label: 'Чек возврата' }
      : null;

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <Typography variant="body2" sx={{ color, fontWeight: 600, flex: 1, minWidth: 0 }}>{text}</Typography>
      {action && (
        <Button size="small" onClick={() => onPrint(action.kind)} disabled={busy}
          startIcon={busy ? <CircularProgress size={14} color="inherit" /> : <PrintIcon />}>
          {action.label}
        </Button>
      )}
    </Box>
  );
};

const PosOrders: React.FC = () => {
  const theme = useTheme();
  const t = tokens[theme.palette.mode];
  const [filter, setFilter] = React.useState<'all' | 'new' | 'working' | 'payment'>('all');
  const { data: orders = [], isLoading } = usePosOrders();
  const setStatus = useSetOrderStatus();
  const qc = useQueryClient();
  const { data: fiscal } = useFiscalState(false);
  const [confirmCancel, setConfirmCancel] = React.useState<PosOrder | null>(null);
  const [withReturn, setWithReturn] = React.useState(true);
  const [printing, setPrinting] = React.useState<number | null>(null);
  const [error, setError] = React.useState('');
  const [editing, setEditing] = React.useState<PosOrder | null>(null);
  const [paying, setPaying] = React.useState<PosOrder | null>(null);
  const [changeMessage, setChangeMessage] = React.useState('');
  const [changingPayment, setChangingPayment] = React.useState<PosOrder | null>(null);
  const [refundingOrder, setRefundingOrder] = React.useState<PosOrder | null>(null);
  const [refundReason, setRefundReason] = React.useState('');
  const [selectedOrder, setSelectedOrder] = React.useState<PosOrder | null>(null);
  const changeOrderPayment = useChangeShiftOrderPayment();
  const refundPosOrder = useRefundPosOrder();

  const print = async (id: number, kind: 'sell' | 'return') => {
    setPrinting(id);
    setError('');
    try {
      const r = await (kind === 'sell' ? fiscalSell(id) : fiscalReturn(id));
      if (r.status !== 'done') setError(`Чек по заказу № ${id} не пробит${r.error ? `: ${r.error}` : ''}`);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setPrinting(null);
      qc.invalidateQueries({ queryKey: ['pos'] });
      qc.invalidateQueries({ queryKey: ['fiscal'] });
    }
  };

  const printPrecheck = async (id: number) => {
    setPrinting(id);
    setError('');
    try { await printPosPrecheck(id); }
    catch (e) { setError(apiError(e)); }
    finally { setPrinting(null); }
  };

  const cancel = async (o: PosOrder, refund: boolean) => {
    setConfirmCancel(null);
    if (await change(o.id, 'Отменён') && refund) await print(o.id, 'return');
  };

  const submitPaymentChange = async () => {
    if (!changingPayment) return;
    const order = changingPayment;
    try {
      const nextMethod = order.paymentMethod === 'cash' ? 'card' : 'cash';
      const result = await changeOrderPayment.mutateAsync({ id: order.id, paymentMethod: nextMethod });
      setChangeMessage(`Заказ №${order.id}: оплата изменена на ${nextMethod === 'cash' ? 'наличные' : 'карту'}${result.returned ? ', старый чек возвращён' : ''}${result.fiscal?.status === 'done' ? ` · новый ФД ${result.fiscal.fiscalDocumentNumber ?? '—'}` : result.fiscal?.status === 'error' ? ` · новый чек не пробит: ${result.fiscal.error ?? 'ошибка кассы'}` : ''}`);
      setChangingPayment(null);
    } catch (e) { setError(apiError(e)); }
  };

  const submitPosRefund = async () => {
    if (!refundingOrder) return;
    try {
      const result = await refundPosOrder.mutateAsync({ id: refundingOrder.id, reason: refundReason.trim() });
      setChangeMessage(`Заказ №${refundingOrder.id}: возврат зарегистрирован${result.returned ? ` · чек возврата ФД ${result.returned.fiscalDocumentNumber ?? '—'}` : ''}. Деньги верните гостю через кассу или терминал.`);
      setRefundingOrder(null);
      setRefundReason('');
    } catch (e) { setError(apiError(e)); }
  };

  const newOrders = orders.filter(o => o.status === 'Новый');
  const paymentOrders = orders.filter(o => o.status === 'Готов' && o.paymentStatus !== 'paid' && o.paymentStatus !== 'refunded');
  const workingOrders = orders.filter(o => ['Принят', 'Готовится', 'Готов', 'В пути'].includes(o.status)
    && !(o.status === 'Готов' && o.paymentStatus !== 'paid' && o.paymentStatus !== 'refunded'));
  const counts = { all: orders.length, new: newOrders.length, working: workingOrders.length, payment: paymentOrders.length };
  const list = filter === 'new' ? newOrders : filter === 'working' ? workingOrders : filter === 'payment' ? paymentOrders : orders;
  const emptyMessage = filter === 'all' ? 'Заказов за смену ещё не было'
    : filter === 'new' ? 'Нет новых заказов'
      : filter === 'working' ? 'Нет заказов в работе' : 'Нет заказов, ожидающих оплаты';

  const filterButton = (key: keyof typeof counts, label: string) => (
    <ToggleButton key={key} value={key} sx={{ px: { xs: 0.75, sm: 1.25 }, py: 0.75, fontSize: '0.875rem' }}>
      <Badge badgeContent={counts[key]} showZero max={999}
        sx={{
          display: 'inline-flex', alignItems: 'center',
          '& .MuiBadge-badge': {
            position: 'static', transform: 'none', ml: 0.75, p: 0,
            minWidth: 20, height: 20, borderRadius: '50%',
            fontSize: '0.68rem', fontWeight: 800,
            bgcolor: filter === key ? 'primary.main' : 'action.selected',
            color: filter === key ? 'primary.contrastText' : 'text.secondary',
          },
        }}>
        <Box component="span">{label}</Box>
      </Badge>
    </ToggleButton>
  );

  const change = async (id: number, status: string) => {
    try { await setStatus.mutateAsync({ id, status }); return true; } catch (e) { setError(apiError(e)); return false; }
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
        <ToggleButtonGroup exclusive size="small" value={filter} onChange={(_, value) => value && setFilter(value)}
          sx={{ maxWidth: '100%', overflowX: 'auto', flexWrap: 'nowrap', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' } }}>
          {filterButton('all', 'Все заказы')}
          {filterButton('new', 'Новые')}
          {filterButton('working', 'В работе')}
          {filterButton('payment', 'Ожидают оплаты')}
        </ToggleButtonGroup>
      </Box>
      {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}

      {isLoading ? (
        <Box sx={{ display: 'grid', placeItems: 'center', py: 6 }}><CircularProgress /></Box>
      ) : list.length === 0 ? (
        <Box sx={{ bgcolor: 'background.paper', borderRadius: '20px', py: 6, textAlign: 'center', color: 'text.secondary' }}>
          {emptyMessage}
        </Box>
      ) : (
        <Box sx={{
          display: 'grid', width: '100%', maxWidth: 1680,
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' },
          alignItems: 'start', gap: 1.25,
        }}>
          {list.map(o => {
            const color = STATUS_COLORS[o.status] ?? '#7B776F';
            const next = NEXT_STATUS[o.status];
            const paymentLabel = o.paymentStatus === 'refunded' ? 'Возврат'
              : o.paymentStatus !== 'paid' ? 'Ожидает оплаты'
                : o.paymentMethod === 'cash' ? 'Наличные'
                  : o.paymentMethod === 'card' ? 'Карта'
                    : o.paymentMethod === 'check' ? 'Счёт стола' : o.paymentMethod === 'mixed' ? 'Раздельно' : 'Онлайн';
            return (
              <Box key={o.id} sx={{
                bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider',
                borderRadius: '16px', p: 1.5, display: 'flex', flexDirection: 'column', gap: 0.75,
                boxShadow: theme.palette.mode === 'light' ? '0 3px 14px rgba(33,32,31,0.045)' : 'none',
              }}>
                <ButtonBase onClick={() => setSelectedOrder(o)} sx={{ display: 'flex', flexDirection: 'column', gap: 0.65, width: '100%', alignItems: 'stretch', textAlign: 'left', borderRadius: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                  <Typography sx={{ fontWeight: 800, fontSize: '1.1rem', flex: 1 }}>№ {o.id}</Typography>
                  <Chip size="small" label={o.status} sx={{ bgcolor: `${color}1f`, color, fontWeight: 700 }} />
                </Box>
                <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.3 }}>
                  {new Date(o.createdAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                  {' · '}{o.deliveryType === 'Самовывоз' ? 'с собой' : o.deliveryType === 'В зале' ? 'в зале' : o.deliveryType.toLowerCase()}
                  {o.source !== 'pos' ? ' · сайт' : ''}
                  {o.customerName && o.customerName !== 'Гость' ? ` · ${o.customerName}` : ''}
                </Typography>
                <Box className="order-items" sx={{ bgcolor: t.surfaceMuted, borderRadius: '10px', px: 1.25, py: 0.75, transition: 'background-color 120ms ease', '.MuiButtonBase-root:hover &': { bgcolor: 'action.hover' } }}>
                  {o.items.slice(0, 3).map((i, idx) => (
                    <Typography key={idx} variant="body2" sx={{ fontSize: '0.84rem', lineHeight: 1.35 }}>
                      <b>{i.quantity}×</b> {i.name}
                      {i.addons.length > 0 && <Box component="span" sx={{ color: 'text.secondary' }}> + {i.addons.map(a => a.addonName).join(', ')}</Box>}
                    </Typography>
                  ))}
                  {o.items.length > 3 && <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.25 }}>Ещё {o.items.length - 3} поз.</Typography>}
                  {o.notes && <Typography variant="caption" sx={{ mt: 0.25, fontStyle: 'italic' }}>«{o.notes}»</Typography>}
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.25 }}>
                  <Typography sx={{ fontWeight: 800, fontSize: '1rem', flex: 1 }}>{money(o.total)}</Typography>
                  <Chip size="small" variant="outlined" label={paymentLabel}
                    color={o.paymentStatus === 'paid' ? 'success' : o.paymentStatus === 'refunded' ? 'default' : 'warning'}
                    sx={{ fontWeight: 650 }} />
                </Box>
                </ButtonBase>
                {next && <Button variant="contained" color="secondary" size="small" fullWidth sx={{ minHeight: 34, py: 0.5 }}
                  onClick={() => void change(o.id, next.status)} disabled={setStatus.isPending}>
                  {next.label}
                </Button>}
              </Box>
            );
          })}
        </Box>
      )}

      <Dialog open={!!selectedOrder} onClose={() => setSelectedOrder(null)} maxWidth="sm" fullWidth>
        <DialogContent>
          <Typography sx={{ fontWeight: 800, fontSize: '1.2rem' }}>Заказ № {selectedOrder?.id}</Typography>
          {selectedOrder && <>
            <Typography color="text.secondary" sx={{ mb: 1 }}>{selectedOrder.status} · {money(selectedOrder.total)} · {selectedOrder.paymentStatus === 'paid' ? (selectedOrder.paymentMethod === 'cash' ? 'наличные' : selectedOrder.paymentMethod === 'card' ? 'карта' : 'онлайн') : 'не оплачен'}</Typography>
            <Box sx={{ bgcolor: 'action.hover', borderRadius: 2, p: 1.5 }}>
              {selectedOrder.items.map((item, index) => <Typography key={index} variant="body2">{item.quantity} × {item.name}{item.addons.length ? ` + ${item.addons.map(a => a.addonName).join(', ')}` : ''}</Typography>)}
            </Box>
            {selectedOrder.notes && <Typography sx={{ mt: 1 }} color="text.secondary">Комментарий: {selectedOrder.notes}</Typography>}
            {selectedOrder.source === 'pos' && <Button size="small" sx={{ mt: 1 }} startIcon={<PrintIcon />} disabled={printing === selectedOrder.id} onClick={() => void printPrecheck(selectedOrder.id)}>
              {printing === selectedOrder.id ? 'Печать…' : 'Предчек · печать / повторить'}
            </Button>}
            {selectedOrder.paymentStatus === 'paid' && fiscal?.enabled && ['cash', 'card'].includes(selectedOrder.paymentMethod) &&
              <FiscalLine order={selectedOrder} busy={printing === selectedOrder.id} onPrint={kind => print(selectedOrder.id, kind)} />}
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 2 }}>
              {selectedOrder.paymentStatus === 'paid' && ['cash', 'card'].includes(selectedOrder.paymentMethod) && selectedOrder.status !== 'Отменён' &&
                <Button onClick={() => { setChangingPayment(selectedOrder); setSelectedOrder(null); }}>Сменить оплату</Button>}
              {selectedOrder.source === 'pos' && selectedOrder.paymentStatus === 'paid' && ['Выполнен', 'Доставлен', 'Отменён'].includes(selectedOrder.status) &&
                <Button color="error" onClick={() => { setRefundingOrder(selectedOrder); setRefundReason(''); setSelectedOrder(null); }}>Возврат</Button>}
              {selectedOrder.source === 'pos' && (['Новый', 'Принят'].includes(selectedOrder.status) || (selectedOrder.paymentStatus === 'paid' && ['Выполнен', 'Доставлен'].includes(selectedOrder.status))) && selectedOrder.paymentStatus !== 'refunded' &&
                <Button onClick={() => { setEditing(selectedOrder); setSelectedOrder(null); }}>{selectedOrder.paymentStatus === 'paid' ? 'Редактировать заказ' : 'Редактировать предчек'}</Button>}
              {selectedOrder.source === 'pos' && selectedOrder.paymentStatus === 'unpaid' &&
                <Button variant="contained" onClick={() => { setPaying(selectedOrder); setSelectedOrder(null); }}>Оплатить</Button>}
              {!['Выполнен', 'Доставлен', 'Отменён'].includes(selectedOrder.status) &&
                <Button color="error" onClick={() => { setWithReturn(true); setConfirmCancel(selectedOrder); setSelectedOrder(null); }}>Отменить заказ</Button>}
            </Box>
          </>}
        </DialogContent>
        <DialogActions><Button onClick={() => setSelectedOrder(null)}>Закрыть</Button></DialogActions>
      </Dialog>

      <PosDraftDialogs
        editing={editing}
        paying={paying}
        onCloseEdit={() => setEditing(null)}
        onClosePay={() => setPaying(null)}
        onPayment={result => {
          if (result.change != null && result.change > 0) setChangeMessage(`Сдача: ${money(result.change)}`);
          if (result.fiscal?.status === 'error') setError(`Продажа оплачена, но фискальный чек не пробит: ${result.fiscal.error ?? 'ошибка кассы'}`);
        }}
        onEditDone={result => setChangeMessage(result.paymentStatus === 'paid'
          ? `Заказ №${result.id} изменён${result.returned ? ' · старый чек возвращён' : ''}${result.fiscal?.status === 'done' ? ` · новый чек ФД ${result.fiscal.fiscalDocumentNumber ?? '—'}` : result.fiscal?.status === 'error' ? ` · новый чек не пробит: ${result.fiscal.error ?? 'ошибка кассы'}` : result.fiscalSkipped ? ' · фискализация отключена' : ''}`
          : `Предчек №${result.id} изменён`)}
      />

      <Dialog open={!!confirmCancel} onClose={() => setConfirmCancel(null)} maxWidth="xs" fullWidth>
        <DialogContent>
          <Typography sx={{ fontWeight: 700, fontSize: '1.1rem', mb: 1 }}>Отменить заказ № {confirmCancel?.id}?</Typography>
          <Typography color="text.secondary">
            {confirmCancel?.paymentStatus === 'unpaid'
              ? 'Предчек будет отменён. Оплата ещё не принималась.'
              : `Продукты вернутся на склад. Деньги нужно вернуть вручную${confirmCancel?.paymentMethod === 'card' ? ' через терминал' : ''}.`}
          </Typography>
          {confirmCancel?.sold && (
            <FormControlLabel sx={{ mt: 1 }} control={<Checkbox checked={withReturn} onChange={e => setWithReturn(e.target.checked)} />} label="Пробить чек возврата" />
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 3 }}>
          <Button onClick={() => setConfirmCancel(null)} sx={{ color: 'text.secondary' }}>Нет</Button>
          <Button variant="contained" color="error" onClick={() => { if (confirmCancel) void cancel(confirmCancel, confirmCancel.sold && withReturn); }}>
            Отменить заказ
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={!!changingPayment} onClose={() => !changeOrderPayment.isPending && setChangingPayment(null)} maxWidth="xs" fullWidth>
        <DialogContent>
          <Typography sx={{ fontWeight: 700, fontSize: '1.1rem', mb: 1 }}>Изменить оплату заказа № {changingPayment?.id}?</Typography>
          <Typography color="text.secondary">
            {changingPayment?.paymentMethod === 'cash' ? 'Наличные → карта' : 'Карта → наличные'}. Если чек уже пробит, система вернёт старый фискальный чек и оформит новый.
          </Typography>
          <Alert severity="info" sx={{ mt: 1.5 }}>Фактически верните оплату прежним способом и примите её новым способом.</Alert>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 3 }}>
          <Button onClick={() => setChangingPayment(null)} disabled={changeOrderPayment.isPending}>Назад</Button>
          <Button variant="contained" onClick={() => void submitPaymentChange()} disabled={changeOrderPayment.isPending}
            startIcon={changeOrderPayment.isPending ? <CircularProgress size={16} color="inherit" /> : undefined}>Сменить оплату</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={!!refundingOrder} onClose={() => !refundPosOrder.isPending && setRefundingOrder(null)} maxWidth="xs" fullWidth>
        <DialogContent>
          <Typography sx={{ fontWeight: 700, fontSize: '1.1rem', mb: 1 }}>Вернуть оплату по заказу № {refundingOrder?.id}?</Typography>
          <Alert severity="warning" sx={{ mb: 1.5 }}>Деньги нужно вернуть гостю через кассу или терминал. Если чек уже пробит, система также пробьёт чек возврата.</Alert>
          <TextField size="small" fullWidth label="Причина возврата" value={refundReason} onChange={e => setRefundReason(e.target.value)} slotProps={{ htmlInput: { maxLength: 300 } }} />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 3 }}>
          <Button onClick={() => setRefundingOrder(null)} disabled={refundPosOrder.isPending}>Назад</Button>
          <Button variant="contained" color="error" onClick={() => void submitPosRefund()} disabled={refundPosOrder.isPending || refundReason.trim().length < 3}
            startIcon={refundPosOrder.isPending ? <CircularProgress size={16} color="inherit" /> : undefined}>Зарегистрировать возврат</Button>
        </DialogActions>
      </Dialog>
      <Snackbar open={!!changeMessage} autoHideDuration={5000} onClose={() => setChangeMessage('')} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
        <Alert severity="success" onClose={() => setChangeMessage('')}>{changeMessage}</Alert>
      </Snackbar>
    </Box>
  );
};

// ============ Онлайн-касса ============

/** Смена на кассе АТОЛ: состояние, открыть, X-отчёт, закрыть (Z-отчёт) */
const ShiftControl: React.FC = () => {
  const qc = useQueryClient();
  const { data } = useFiscalState(true);
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirmClose, setConfirmClose] = React.useState(false);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);

  if (!data?.enabled) return null;
  const state = data.shiftError ? 'error' : data.shiftState ?? 'unknown';
  const color = state === 'opened' ? tokens.herb : state === 'closed' ? '#7B776F' : tokens.chili;
  const label = data.shiftError ? 'Касса недоступна' : `${SHIFT_TEXT[state] ?? 'Смена'}${state === 'opened' && data.shiftNumber ? ` № ${data.shiftNumber}` : ''}`;

  const run = async (op: 'open' | 'close' | 'x') => {
    setAnchor(null);
    setConfirmClose(false);
    setBusy(true);
    setMessage(null);
    try {
      const r = await fiscalShift(op);
      qc.setQueryData(['fiscal', 'status', true], r);
      setMessage({ ok: true, text: op === 'open' ? 'Смена открыта' : op === 'close' ? 'Смена закрыта, Z-отчёт напечатан' : 'X-отчёт напечатан' });
    } catch (e) {
      setMessage({ ok: false, text: apiError(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Chip
        icon={busy ? <CircularProgress size={14} /> : <PrintIcon />}
        label={label}
        onClick={e => setAnchor(e.currentTarget)}
        sx={{ bgcolor: `${color}1f`, color, fontWeight: 700, '& .MuiChip-icon': { color } }}
      />
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        {data.shiftError && <MenuItem disabled sx={{ whiteSpace: 'normal', maxWidth: 320 }}>{data.shiftError}</MenuItem>}
        <MenuItem onClick={() => run('open')} disabled={state === 'opened'}>Открыть смену</MenuItem>
        <MenuItem onClick={() => run('x')}>X-отчёт</MenuItem>
        <MenuItem onClick={() => { setAnchor(null); setConfirmClose(true); }} disabled={state === 'closed'}>Закрыть смену (Z-отчёт)</MenuItem>
        <MenuItem onClick={() => { setAnchor(null); qc.invalidateQueries({ queryKey: ['fiscal'] }); }}>Обновить состояние</MenuItem>
      </Menu>
      <Dialog open={confirmClose} onClose={() => setConfirmClose(false)} maxWidth="xs" fullWidth>
        <DialogContent>
          <Typography sx={{ fontWeight: 700, fontSize: '1.1rem', mb: 1 }}>Закрыть смену на кассе?</Typography>
          <Typography color="text.secondary">Касса напечатает Z-отчёт. Новые чеки откроют следующую смену.</Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 3 }}>
          <Button onClick={() => setConfirmClose(false)} sx={{ color: 'text.secondary' }}>Нет</Button>
          <Button variant="contained" color="secondary" onClick={() => run('close')}>Закрыть смену</Button>
        </DialogActions>
      </Dialog>
      <Snackbar open={!!message} autoHideDuration={5000} onClose={() => setMessage(null)} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
        <Alert severity={message?.ok ? 'success' : 'error'} onClose={() => setMessage(null)}>{message?.text}</Alert>
      </Snackbar>
    </>
  );
};

// ============ Страница ============

/**
 * Касса: заказы у стойки — в зале и с собой. Чек → оплата → заказ сразу на кухне.
 */
const PosPage: React.FC = () => {
  useWorkScreen();
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'));
  const isFullscreen = useIsFullscreen();
  const { data: summary } = usePosSummary();
  const [tab, setTab] = React.useState<'new' | 'orders'>('new');
  const [lines, setLines] = React.useState<TicketLine[]>([]);
  const [picking, setPicking] = React.useState<Dish | null>(null);
  const [ticketOpen, setTicketOpen] = React.useState(false);
  const [done, setDone] = React.useState<{ id: number; payment?: PosPaymentResult } | null>(null);
  const [toast, setToast] = React.useState('');

  const addLine = (card: Dish, child: Dish, quantity: number, addons: SelectedAddon[], comment: string, weight?: number) => {
    const key = lineKey(child.id, addons, comment, weight);
    const baseVariant = card.children && card.children.length > 1 ? child.name : child.name !== 'Стандарт' && child.name !== card.name ? child.name : null;
    setLines(prev => {
      const existing = prev.find(l => l.key === key);
      if (existing) return prev.map(l => (l.key === key ? { ...l, quantity: l.quantity + quantity } : l));
      return [...prev, {
        key,
        dishId: child.id,
        title: card.name,
        variant: weight ? [baseVariant, weightLabel(weight)].filter(Boolean).join(', ') : baseVariant,
        unitPrice: weight ? priceForWeight(child.price, weight) : child.price,
        weight,
        quantity,
        addons,
        comment,
        allowed: allowedOrderTypes(card, child),
      }];
    });
    setToast(`${card.name} — в чеке`);
  };

  const pick = (card: Dish) => {
    const children = card.children ?? [];
    // Один вариант и нет добавок — сразу в чек, без лишних окон
    if (children.length === 1 && !hasAddons(card) && !hasAddons(children[0]) && !isWeightedDish(card, children[0])) {
      addLine(card, children[0], 1, [], '');
      return;
    }
    setPicking(card);
  };

  const total = lines.reduce((s, l) => s + lineTotal(l), 0);
  const count = lines.reduce((s, l) => s + l.quantity, 0);

  const ticket = (
    <Ticket
      lines={lines}
      onChange={setLines}
      onDone={(id, payment) => { setDone({ id, payment }); setLines([]); setTicketOpen(false); setTab('orders'); }}
    />
  );

  return (
    <Box sx={{ py: { xs: 1.5, sm: 2 }, pb: { xs: lines.length ? 12 : 2, md: 2 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 2, flexWrap: 'wrap' }}>
        <Typography variant="h4" component="h1" sx={{ fontSize: { xs: '1.6rem', sm: '2rem' } }}>Касса</Typography>
        <ToggleButtonGroup exclusive size="small" value={tab} onChange={(_, v) => v && setTab(v)}>
          <ToggleButton value="new">Новый заказ</ToggleButton>
          <ToggleButton value="orders">Заказы смены</ToggleButton>
        </ToggleButtonGroup>
        {summary && (
          <Box sx={{ ml: { md: 'auto' }, display: 'flex', gap: 2, color: 'text.secondary', fontSize: '0.9rem', flexWrap: 'wrap' }}>
            <span>Смена: <b style={{ color: theme.palette.text.primary }}>{orderCountText(summary.count)}</b></span>
            <span>Выручка <b style={{ color: theme.palette.text.primary }}>{money(summary.total)}</b></span>
            <span>нал {money(summary.cash)} · карта {money(summary.card)}</span>
          </Box>
        )}
        <Box sx={{ ml: summary ? 0 : 'auto', display: 'flex', gap: 1, alignItems: 'center' }}><ShiftControl /><FullscreenButton /></Box>
      </Box>

      {tab === 'orders' ? <PosOrders /> : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 380px' }, gap: 2, alignItems: 'start' }}>
          <PosMenu onPick={pick} />
          {isDesktop && (
            <Box sx={{ position: 'sticky', top: isFullscreen ? 16 : 84, height: isFullscreen ? 'calc(100vh - 32px)' : 'calc(100vh - 100px)', bgcolor: 'background.paper', borderRadius: '24px', overflow: 'hidden' }}>
              {ticket}
            </Box>
          )}
        </Box>
      )}

      {/* Телефон/планшет: чек снизу */}
      {!isDesktop && tab === 'new' && lines.length > 0 && (
        <Box sx={{ position: 'fixed', left: 0, right: 0, bottom: 0, p: 1.5, pb: 'calc(12px + env(safe-area-inset-bottom))', zIndex: theme.zIndex.appBar, bgcolor: 'background.paper', borderTop: '1px solid', borderColor: 'divider' }}>
          <Button fullWidth variant="contained" color="secondary" size="large" onClick={() => setTicketOpen(true)} sx={{ minHeight: 52 }}>
            Чек · {count} поз. · {money(total)}
          </Button>
        </Box>
      )}
      {!isDesktop && (
        <Drawer anchor="bottom" open={ticketOpen} onClose={() => setTicketOpen(false)} PaperProps={{ sx: { height: '92vh', borderTopLeftRadius: 24, borderTopRightRadius: 24 } }}>
          {ticket}
        </Drawer>
      )}

      <ProductModal
        open={!!picking}
        product={picking}
        onClose={() => setPicking(null)}
        onAddToCart={(product, quantity, addons, instructions, child, weight) => {
          addLine(product, child ?? product, quantity, addons, instructions, weight);
        }}
      />

      {/* Заказ создан или оплачен */}
      <Dialog open={!!done} onClose={() => setDone(null)} maxWidth="xs" fullWidth>
        <DialogContent sx={{ textAlign: 'center', pt: 4 }}>
          <CheckIcon sx={{ fontSize: 64, color: tokens.herb }} />
          <Typography sx={{ fontWeight: 800, fontSize: '1.6rem', mt: 1 }}>{done?.payment ? 'Оплачено' : 'Предчек'} № {done?.id}</Typography>
          <Typography color="text.secondary">
            {done?.payment
              ? `Способ оплаты: ${done.payment.paymentMethod === 'cash' ? 'наличные' : 'карта'}${done.payment.change != null ? ` · сдача ${money(done.payment.change)}` : ''}${done.payment.fiscal?.status === 'done' ? ` · фискальный чек ФД № ${done.payment.fiscal.fiscalDocumentNumber ?? '—'}` : ''}`
              : 'Заказ создан без оплаты. Его можно рассчитать в заказах смены.'}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 3 }}>
          <Button fullWidth variant="contained" color="secondary" size="large" autoFocus onClick={() => setDone(null)}>
            К заказам
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={!!toast}
        autoHideDuration={1200}
        onClose={() => setToast('')}
        message={toast}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      />
    </Box>
  );
};

export default PosPage;
