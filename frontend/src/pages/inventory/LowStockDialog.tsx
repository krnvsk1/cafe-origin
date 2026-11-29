import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography, Stack, useMediaQuery, useTheme,
} from '@mui/material';
import { DownloadOutlined } from '@mui/icons-material';
import { apiError, downloadLowStock, fmtQty, useLowStockPreview } from '../../api/inventory';

export default function LowStockDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const mobile = useMediaQuery(useTheme().breakpoints.down('sm'));
  const { data, isFetching, isError, error, refetch } = useLowStockPreview(open);

  return (
    <Dialog open={open} onClose={onClose} fullScreen={mobile} fullWidth maxWidth="md" aria-labelledby="low-stock-title">
      <DialogTitle id="low-stock-title">Низкие остатки</DialogTitle>
      <DialogContent dividers>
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
          <Stack component="ul" spacing={1.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {data.map((item, index) => (
              <Box component="li" key={index} sx={{ p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 2, overflowWrap: 'anywhere' }}>
                <Typography fontWeight={700}>{item.name}</Typography>
                {item.category && <Typography variant="body2" color="text.secondary">{item.category}</Typography>}
                <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1, my: 1.5 }}>
                  <Box>
                    <Typography component="dt" variant="caption" color="text.secondary">Остаток</Typography>
                    <Typography component="dd" sx={{ m: 0, fontWeight: 700 }}>{fmtQty(item.quantity, item.unit)}</Typography>
                  </Box>
                  <Box>
                    <Typography component="dt" variant="caption" color="text.secondary">Мин. остаток</Typography>
                    <Typography component="dd" sx={{ m: 0 }}>{fmtQty(item.minQuantity, item.unit)}</Typography>
                  </Box>
                </Box>
                <Typography variant="caption" color="text.secondary">Частые поставщики</Typography>
                <SupplierList suppliers={item.suppliers} />
              </Box>
            ))}
          </Stack>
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
