import { useState } from 'react';
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Stack,
  Switch, TextField, useMediaQuery, useTheme,
} from '@mui/material';
import { apiError } from '../../api/inventory';
import { useSaveTBankSettings } from '../../api/tbank';

interface Props {
  enabled: boolean;
  accountNumber: string;
  hasToken: boolean;
  onClose: () => void;
}

export default function TBankSettingsDialog(props: Props) {
  const mobile = useMediaQuery(useTheme().breakpoints.down('sm'));
  const [enabled, setEnabled] = useState(props.enabled);
  const [accountNumber, setAccountNumber] = useState(props.accountNumber);
  const [token, setToken] = useState('');
  const save = useSaveTBankSettings();
  const accountValid = /^([0-9]{20}|[0-9]{22})$/.test(accountNumber);
  const canSave = !save.isPending && (accountValid || (!enabled && !accountNumber))
    && (!enabled || props.hasToken || !!token.trim());

  return (
    <Dialog open fullWidth fullScreen={mobile} maxWidth="sm"
      aria-labelledby="tbank-settings-title" onClose={() => !save.isPending && props.onClose()}>
      <DialogTitle id="tbank-settings-title">Т‑Бизнес</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2} component="form" id="tbank-settings-form" onSubmit={event => {
          event.preventDefault();
          if (canSave) save.mutate({ enabled, accountNumber, token: token.trim() || undefined }, { onSuccess: props.onClose });
        }}>
          {save.isError && <Alert severity="error">{apiError(save.error)}</Alert>}
          <FormControlLabel label="Разрешить создание черновиков"
            control={<Switch checked={enabled} disabled={save.isPending} onChange={e => setEnabled(e.target.checked)} />} />
          <TextField label="Расчётный счёт для списания" value={accountNumber} disabled={save.isPending}
            onChange={e => setAccountNumber(e.target.value.replace(/[^0-9]/g, ''))}
            error={accountNumber.length > 0 && !accountValid}
            helperText="20 или 22 цифры" slotProps={{ htmlInput: { inputMode: 'numeric', maxLength: 22 } }} />
          <TextField label={props.hasToken ? 'Новый токен' : 'Токен Т‑Бизнеса'} value={token} type="password"
            autoComplete="new-password" disabled={save.isPending} onChange={e => setToken(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 4096 } }}
            helperText={props.hasToken ? 'Оставьте поле пустым, чтобы сохранить текущий токен' : 'Нужен токен с разрешением на создание черновиков платежей'} />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={props.onClose} disabled={save.isPending}>Отмена</Button>
        <Button type="submit" form="tbank-settings-form" variant="contained" disabled={!canSave}>
          {save.isPending ? 'Сохраняем…' : 'Сохранить'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
