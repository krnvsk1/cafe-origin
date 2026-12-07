import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import { DownloadOutlined } from '@mui/icons-material';
import { apiError, downloadLowStock, fmtQty, useLowStockPreview } from '../../api/inventory';

const mobileColumns = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) repeat(2, minmax(0, 5rem))',
  columnGap: 1,
  alignItems: 'baseline',
} as const;

export default function LowStockDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const mobile = useMediaQuery(useTheme().breakpoints.down('sm'));
  const { data, isFetching, isError, error, refetch } = useLowStockPreview(open);

  return (
    <Dialog open={open} onClose={onClose} fullScreen={mobile} fullWidth maxWidth="md" aria-labelledby="low-stock-title">
      <DialogTitle id="low-stock-title">Низкие остатки</DialogTitle>
      <DialogContent dividers sx={{ px: { xs: 1.75, sm: 3 }, py: { xs: 1, sm: 2 } }}>
        {isFetching ? (
          <Box sx={{ display: 'grid', placeItems: 'center', py: 4 }}>
            <CircularProgress aria-label="Загружаем остатки" />
          </Box>
        ) : isError ? (
          <Alert severity="error" action={<Button color="inherit" onClick={() => void refetch()}>Повторить</Button>}>
            {apiError(error, 'Не удалось загрузить остатки')}
          </Alert>
        ) : !data?.length ? (
          <Typography color="text.secondary">Нет позиций с низким остатком</Typography>
        ) : mobile ? (
          <Box aria-label="Позиции с низким остатком" sx={{ overflowWrap: 'anywhere' }}>
            <Box sx={{ ...mobileColumns, py: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}>
              <Typography variant="caption" color="text.secondary">Позиция</Typography>
              <Typography variant="caption" color="text.secondary">Остаток</Typography>
              <Typography variant="caption" color="text.secondary">Мин.</Typography>
            </Box>
            {data.map((item, index) => (
              <Box key={index} sx={{ ...mobileColumns, py: 1, rowGap: 0.25, borderBottom: '1px solid', borderColor: 'divider' }}>
                <Typography variant="body2" fontWeight={700}>{item.name}</Typography>
                <Typography aria-label={`Остаток ${fmtQty(item.quantity, item.unit)}`} variant="body2" color="error.main" fontWeight={700}>{fmtQty(item.quantity, item.unit)}</Typography>
                <Typography aria-label={`Минимальный остаток ${fmtQty(item.minQuantity, item.unit)}`} variant="body2" color="text.secondary">{fmtQty(item.minQuantity, item.unit)}</Typography>
                <Typography variant="caption" color="text.secondary" sx={{ gridColumn: '1 / -1' }}>
                  {item.suppliers.length
                    ? item.suppliers.map(supplier => `${supplier.name} (${supplier.deliveries})`).join(' · ')
                    : 'Нет приходов с поставщиком'}
                </Typography>
              </Box>
            ))}
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', pt: 1 }}>
              В скобках указано число приходных накладных
            </Typography>
          </Box>
        ) : (
          <TableContainer>
            <Table size="small" aria-label="Позиции с низким остатком">
              <TableHead>
                <TableRow>
                  <TableCell>Позиция</TableCell>
                  <TableCell align="right">Остаток</TableCell>
                  <TableCell align="right">Мин. остаток</TableCell>
                  <TableCell>Частые поставщики</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.map((item, index) => (
                  <TableRow key={index}>
                    <TableCell component="th" scope="row">
                      {item.name}
                      {item.category && <Typography display="block" variant="caption" color="text.secondary">{item.category}</Typography>}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{fmtQty(item.quantity, item.unit)}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{fmtQty(item.minQuantity, item.unit)}</TableCell>
                    <TableCell>
                      <SupplierList suppliers={item.suppliers} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 2, pb: mobile ? 'max(8px, env(safe-area-inset-bottom))' : 1, flexWrap: 'wrap' }}>
        <Button onClick={onClose} sx={{ minHeight: 44 }}>Закрыть</Button>
        <Button variant="contained" sx={{ minHeight: 44 }} startIcon={<DownloadOutlined />} disabled={isFetching || isError || !data?.length}
          onClick={() => data && downloadLowStock(data)}>
          Скачать CSV
        </Button>
      </DialogActions>
    </Dialog>
  );
}


function SupplierList({ suppliers }: { suppliers: { name: string; deliveries: number }[] }) {
  if (!suppliers.length) return <Typography variant="body2">Нет приходов с поставщиком</Typography>;
  return suppliers.map((supplier, index) => (
    <Typography variant="body2" key={index}>{supplier.name} · накладных: {supplier.deliveries}</Typography>
  ));
}
