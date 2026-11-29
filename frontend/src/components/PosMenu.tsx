import * as React from 'react';
import { Box, Typography, TextField, InputAdornment, Chip, CircularProgress, useTheme } from '@mui/material';
import { Search as SearchIcon } from '@mui/icons-material';
import { useDishes } from '../api/hooks';
import type { Dish } from '../types';
import { resolveMediaUrl } from '../utils/media';
import { tokens } from '../theme';

const money = (value: number) => `${Math.round(value * 100) / 100} ₽`.replace('.', ',');

const PosMenu: React.FC<{ onPick: (card: Dish) => void }> = ({ onPick }) => {
  const theme = useTheme();
  const t = tokens[theme.palette.mode];
  const { data: menu = [], isLoading } = useDishes();
  const [search, setSearch] = React.useState('');
  const [section, setSection] = React.useState('');

  const cards = React.useMemo(() =>
    menu
      .filter(i => i.parentId === null || i.parentId === undefined)
      .map(i => ({ ...i, children: (i.children ?? []).filter(c => c.isAvailable) }))
      .filter(i => i.isAvailable && i.children.length > 0),
  [menu]);

  const sections = React.useMemo(() => [...new Set(cards.map(c => c.category?.trim() || 'Меню'))], [cards]);
  const q = search.trim().toLowerCase();
  const visible = cards.filter(c =>
    (!section || (c.category?.trim() || 'Меню') === section) &&
    (!q || c.name.toLowerCase().includes(q) || c.children.some(ch => ch.name.toLowerCase().includes(q))));

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <TextField
        placeholder="Поиск по меню"
        value={search}
        onChange={e => setSearch(e.target.value)}
        size="small"
        sx={{ '& .MuiOutlinedInput-root': { bgcolor: 'background.paper' } }}
        slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon sx={{ color: 'text.secondary' }} /></InputAdornment> } }}
      />
      <Box sx={{ display: 'flex', gap: 0.75, overflowX: 'auto', pb: 0.5, scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' } }}>
        <Chip label="Все" color={section === '' ? 'primary' : 'default'} onClick={() => setSection('')} sx={{ bgcolor: section === '' ? undefined : 'background.paper' }} />
        {sections.map(s => (
          <Chip key={s} label={s} color={section === s ? 'primary' : 'default'} onClick={() => setSection(section === s ? '' : s)}
            sx={{ bgcolor: section === s ? undefined : 'background.paper', flexShrink: 0 }} />
        ))}
      </Box>

      {isLoading ? (
        <Box sx={{ display: 'grid', placeItems: 'center', py: 8 }}><CircularProgress /></Box>
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(3, minmax(0, 1fr))', xl: 'repeat(4, minmax(0, 1fr))' }, gap: 1 }}>
          {visible.map(card => {
            const img = card.primaryImage || card.images?.find(i => i.isPrimary)?.filePath || card.images?.[0]?.filePath;
            const prices = card.children.map(c => c.price);
            const min = Math.min(...prices);
            return (
              <Box
                key={card.id}
                component="button"
                type="button"
                onClick={() => onPick(card)}
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1.25,
                  p: 1,
                  border: 0,
                  borderRadius: '16px',
                  bgcolor: 'background.paper',
                  color: 'text.primary',
                  font: 'inherit',
                  textAlign: 'left',
                  cursor: 'pointer',
                  minHeight: 72,
                  transition: 'transform 0.08s ease, box-shadow 0.15s ease',
                  '&:hover': { boxShadow: '0 4px 14px rgba(33,32,31,0.08)' },
                  '&:active': { transform: 'scale(0.98)' },
                }}
              >
                <Box sx={{ width: 56, height: 56, borderRadius: '12px', overflow: 'hidden', bgcolor: t.surfaceMuted, flexShrink: 0, display: 'grid', placeItems: 'center' }}>
                  {img ? <Box component="img" src={resolveMediaUrl(img)} alt="" loading="lazy" sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <Typography aria-hidden sx={{ fontSize: 26 }}>🍽️</Typography>}
                </Box>
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 600, fontSize: '0.92rem', lineHeight: 1.25, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {card.name}
                  </Typography>
                  <Typography sx={{ fontWeight: 800, fontSize: '0.92rem', mt: 0.25 }}>
                    {card.children.length > 1 && min !== Math.max(...prices) ? 'от ' : ''}{money(min)}{card.isWeighted ? ' / 100 г' : ''}
                  </Typography>
                </Box>
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
};

export default PosMenu;
