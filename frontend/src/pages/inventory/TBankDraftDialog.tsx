import { useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, Stack, TextField, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiError, createTBankDraft, fetchTBankDraft, fmtMoney, type TBankDraftPreview } from '../../api/inventory';

export default function TBankDraftDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const mobile = useMediaQuery(useTheme().breakpoints.down('sm'));
  const query = useQuery({ queryKey: ['tbank-draft', id], queryFn: () => fetchTBankDraft(id), retry: false });
  const send = useMutation({
    mutationFn: (input: Parameters<typeof createTBankDraft>[1]) => createTBankDraft(id, input),
  });
  const preview = query.data && 'amount' in query.data ? query.data : undefined;
  const existing = query.data && 'documentId' in query.data ? query.data : send.data;

  return (
    <Dialog open fullScreen={mobile} fullWidth maxWidth="sm" aria-labelledby="tbank-draft-title"
      onClose={() => !send.isPending && onClose()}>
      <DialogTitle id="tbank-draft-title">Черновик платёжки в Т‑Бизнесе</DialogTitle>
      <DialogContent dividers>
        {query.isPending ? <CircularProgress size={24} aria-label="Загрузка реквизитов" />
          : query.isError ? <Alert severity="error">{apiError(query.error)}</Alert>
          : existing ? (
            <Alert severity="success">
              Черновик создан. Для проверки и подписи откройте Т‑Бизнес.
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>ID {existing.documentId}</Typography>
            </Alert>
          ) : preview && <DraftForm preview={preview} busy={send.isPending}
            error={send.isError ? apiError(send.error) : undefined} onSubmit={send.mutate} />}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={send.isPending}>Закрыть</Button>
        {preview && !existing && (
          <Button type="submit" form="tbank-draft-form" variant="contained" disabled={send.isPending}>
            {send.isPending ? 'Создаём…' : 'Создать в Т‑Бизнесе'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function DraftForm({ preview, busy, error, onSubmit }: {
  preview: TBankDraftPreview;
  busy: boolean;
  error?: string;
  onSubmit: (input: Parameters<typeof createTBankDraft>[1]) => void;
}) {
  const [documentNumber, setDocumentNumber] = useState(preview.documentNumber);
  const [paymentPurpose, setPaymentPurpose] = useState(preview.paymentPurpose);
  const [kpp, setKpp] = useState(preview.kpp);

  return (
    <Stack component="form" id="tbank-draft-form" spacing={2} onSubmit={event => {
      event.preventDefault();
      if (!busy && paymentPurpose.trim()) onSubmit({ preview, documentNumber, kpp, paymentPurpose: paymentPurpose.trim() });
    }}>
      {error && <Alert severity="error">{error}</Alert>}
      <Box sx={{ overflowWrap: 'anywhere' }}>
        <Typography fontWeight={700}>{preview.recipientName} · {fmtMoney(preview.amount)}</Typography>
        <Typography variant="body2">ИНН {preview.inn} · БИК {preview.bankBik}</Typography>
        <Typography variant="body2">Счёт получателя {preview.bankAcnt}</Typography>
        <Typography variant="body2">Счёт для списания {preview.senderAccount}</Typography>
        {preview.corrAccount && <Typography variant="body2">Корр. счёт {preview.corrAccount}</Typography>}
      </Box>
      <TextField label="Номер платёжки" required disabled={busy} value={documentNumber} onChange={e => setDocumentNumber(e.target.value)}
        slotProps={{ htmlInput: { inputMode: 'numeric', pattern: '[0-9]{1,6}', maxLength: 6 } }} />
      <TextField label="КПП получателя" required disabled={busy} value={kpp} onChange={e => setKpp(e.target.value)}
        helperText="Если КПП отсутствует, укажите 0"
        slotProps={{ htmlInput: { inputMode: 'numeric', pattern: '([0-9]{9}|0)', maxLength: 9 } }} />
      <TextField label="Назначение платежа" required disabled={busy} multiline value={paymentPurpose}
        helperText="Сверьте назначение и добавьте сведения о НДС по накладной"
        onChange={e => setPaymentPurpose(e.target.value)} slotProps={{ htmlInput: { maxLength: 210 } }} />
    </Stack>
  );
}
