import * as React from 'react';
import {
  Alert, Box, Button, Collapse, Dialog, DialogActions, DialogContent, IconButton,
  TextField, ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material';
import { Add as AddIcon, DeleteOutline as DeleteIcon, Remove as RemoveIcon } from '@mui/icons-material';
import { usePayPosOrder, useUpdatePosDraft, type PosOrder, type PosOrderEditResult, type PosPaymentResult } from '../api/pos';
import { apiError } from '../api/inventory';
import type { Dish } from '../types';
import ProductModal from '../components/ProductModal';
import PosMenu from '../components/PosMenu';
import { priceForWeight } from '../utils/weight';

const money = (value: number) => `${Math.round(value * 100) / 100} ₽`.replace('.', ',');

interface Props {
  editing: PosOrder | null;
  paying: PosOrder | null;
  onCloseEdit: () => void;
  onClosePay: () => void;
  onPayment: (result: PosPaymentResult) => void;
  onEditDone: (result: PosOrderEditResult) => void;
}

const PosDraftDialogs: React.FC<Props> = ({ editing, paying, onCloseEdit, onClosePay, onPayment, onEditDone }) => {
  const updateDraft = useUpdatePosDraft();
  const payOrder = usePayPosOrder();
  const [items, setItems] = React.useState<PosOrder['items']>([]);
  const [editPicking, setEditPicking] = React.useState<Dish | null>(null);
  const [showAddMenu, setShowAddMenu] = React.useState(false);
  const [editPayment, setEditPayment] = React.useState<'cash' | 'card'>('card');
  const [payMethod, setPayMethod] = React.useState<'cash' | 'card'>('card');
  const [cashReceived, setCashReceived] = React.useState('');
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (!editing) return;
    setItems(editing.items.map(item => ({ ...item, addons: item.addons.map(addon => ({ ...addon })) })));
    setEditPayment(editing.paymentMethod === 'cash' ? 'cash' : 'card');
    setShowAddMenu(false);
    setEditPicking(null);
    setError('');
  }, [editing]);

  React.useEffect(() => {
    if (!paying) return;
    setPayMethod(paying.paymentMethod === 'cash' ? 'cash' : 'card');
    setCashReceived('');
    setError('');
  }, [paying]);

  const saveEdit = async () => {
    if (!editing) return;
    setError('');
    try {
      const result = await updateDraft.mutateAsync({
        id: editing.id,
        source: editing.source === 'online' ? 'online' : 'pos',
        data: {
          items: items.filter(item => item.quantity > 0).map(item => ({
            dishId: item.dishId, quantity: item.quantity, weight: item.weight ?? undefined,
            addons: item.addons.map(addon => ({ addonId: addon.addonId, quantity: addon.quantity })),
            comment: item.comment ?? undefined,
          })),
          orderType: editing.deliveryType === 'Самовывоз' ? 'Самовывоз' : 'В зале',
          paymentMethod: editPayment,
          discountType: editing.manualDiscount > 0 ? 'amount' : null,
          discountValue: editing.manualDiscount > 0 ? editing.manualDiscount : null,
        },
      });
      onCloseEdit();
      onEditDone(result);
    } catch (e) { setError(apiError(e)); }
  };

  const pay = async () => {
    if (!paying) return;
    setError('');
    const received = Number(cashReceived.replace(',', '.'));
    try {
      const result = await payOrder.mutateAsync({
        id: paying.id,
        paymentMethod: payMethod,
        cashReceived: payMethod === 'cash' && cashReceived ? received : null,
      });
      setCashReceived('');
      onClosePay();
      onPayment(result);
    } catch (e) { setError(apiError(e)); }
  };

  return <>
    <Dialog open={!!editing} onClose={onCloseEdit} maxWidth="sm" fullWidth>
      <DialogContent>
        <Typography sx={{ fontWeight: 800, fontSize: '1.2rem', mb: 1 }}>{editing?.paymentStatus === 'paid' ? 'Изменить закрытый заказ' : 'Изменить предчек'} № {editing?.id}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Можно добавить, убрать позицию или изменить количество. Итог пересчитает сервер.</Typography>
        {editing?.paymentStatus === 'paid' && <Alert severity="warning" sx={{ mb: 1 }}>После сохранения старый чек вернётся, затем пробьётся чек с новым составом. Фактически верните гостю старую сумму и примите новую. Состав можно исправить до начала приготовления или после завершения заказа.</Alert>}
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {items.map((item, index) => (
            <Box key={`${item.dishId}-${index}`} sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1, bgcolor: 'action.hover', borderRadius: 2 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontWeight: 600 }}>{item.name}</Typography>
                {item.addons.length > 0 && <Typography variant="body2" color="text.secondary">+ {item.addons.map(a => a.addonName).join(', ')}</Typography>}
              </Box>
              <IconButton size="small" aria-label="Уменьшить количество" onClick={() => setItems(current => current.flatMap((x, i) => i !== index ? [x] : x.quantity <= 1 ? [] : [{ ...x, quantity: x.quantity - 1 }]))}>
                {item.quantity <= 1 ? <DeleteIcon fontSize="small" /> : <RemoveIcon fontSize="small" />}
              </IconButton>
              <Typography sx={{ minWidth: 22, textAlign: 'center', fontWeight: 700 }}>{item.quantity}</Typography>
              <IconButton size="small" aria-label="Увеличить количество" onClick={() => setItems(current => current.map((x, i) => i === index ? { ...x, quantity: x.quantity + 1 } : x))}>
                <AddIcon fontSize="small" />
              </IconButton>
            </Box>
          ))}
        </Box>
        <Button sx={{ mt: 1 }} onClick={() => setShowAddMenu(value => !value)}>{showAddMenu ? 'Скрыть меню' : 'Добавить позицию'}</Button>
        <Collapse in={showAddMenu}><PosMenu onPick={setEditPicking} /></Collapse>
        <Typography sx={{ fontWeight: 700, mt: 2, mb: 0.75 }}>Способ оплаты</Typography>
        <ToggleButtonGroup exclusive size="small" value={editPayment} onChange={(_, value) => value && setEditPayment(value)}>
          <ToggleButton value="card">Карта</ToggleButton><ToggleButton value="cash">Наличные</ToggleButton>
        </ToggleButtonGroup>
        {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 3 }}>
        <Button onClick={onCloseEdit}>Закрыть</Button>
        <Button variant="contained" color="secondary" onClick={() => void saveEdit()} disabled={updateDraft.isPending || items.length === 0}>
          {updateDraft.isPending ? 'Сохраняю…' : editing?.paymentStatus === 'paid' ? 'Сохранить и перепробить чеки' : 'Сохранить предчек'}
        </Button>
      </DialogActions>
    </Dialog>
    <ProductModal
      open={!!editPicking}
      product={editPicking}
      onClose={() => setEditPicking(null)}
      onAddToCart={(product, quantity, addons, instructions, child, weight) => {
        const selected = child ?? product;
        const name = selected.name === 'Стандарт' ? product.name : `${product.name} ${selected.name}`;
        setItems(current => [...current, {
          dishId: selected.id, name: weight ? `${name} · ${weight} г` : name, quantity,
          price: weight ? priceForWeight(selected.price, weight) : selected.price,
          weight: weight ?? null, comment: instructions || null,
          addons: addons.map(addon => ({ addonId: addon.addonId, addonName: addon.addonName, quantity: addon.quantity, price: addon.price })),
        }]);
        setEditPicking(null);
        setShowAddMenu(false);
      }}
    />
    <Dialog open={!!paying} onClose={onClosePay} maxWidth="xs" fullWidth>
      <DialogContent>
        <Typography sx={{ fontWeight: 800, fontSize: '1.2rem', mb: 1 }}>Оплатить заказ № {paying?.id}</Typography>
        <Typography sx={{ mb: 2 }}>К оплате: <b>{paying ? money(paying.total) : ''}</b></Typography>
        <ToggleButtonGroup exclusive fullWidth value={payMethod} onChange={(_, value) => value && setPayMethod(value)}>
          <ToggleButton value="card">Карта</ToggleButton><ToggleButton value="cash">Наличные</ToggleButton>
        </ToggleButtonGroup>
        {payMethod === 'cash' && <TextField fullWidth sx={{ mt: 2 }} type="number" label="Получено наличными" value={cashReceived}
          onChange={e => setCashReceived(e.target.value)} slotProps={{ htmlInput: { min: 0, inputMode: 'decimal' } }} />}
        {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 3 }}>
        <Button onClick={onClosePay}>Назад</Button>
        <Button variant="contained" color="secondary" onClick={() => void pay()} disabled={payOrder.isPending ||
          (payMethod === 'cash' && !!cashReceived && Number(cashReceived.replace(',', '.')) < (paying?.total ?? 0))}>
          {payOrder.isPending ? 'Провожу оплату…' : 'Подтвердить оплату'}
        </Button>
      </DialogActions>
    </Dialog>
  </>;
};

export default PosDraftDialogs;
