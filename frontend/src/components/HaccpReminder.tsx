import * as React from 'react';
import { Box, Button, Typography, useTheme } from '@mui/material';
import { FactCheckOutlined as HaccpIcon } from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import { useHaccpToday, isOverdue } from '../api/haccp';
import { useCan, P } from '../auth/permissions';
import { useIsFullscreen } from '../hooks/useFullscreen';
import { tokens } from '../theme';

/**
 * Висящее оповещение «журналы ХАССП не заполнены» — на любой странице (и на кассе/кухне во весь экран)
 * у всех, у кого есть доступ к журналам. Закрыть нельзя: пропадает само, когда сегодняшние проверки сделаны.
 */
const HaccpReminder: React.FC = () => {
  const can = useCan();
  const allowed = can(P.Haccp, P.HaccpManage);
  const { data } = useHaccpToday(allowed);
  const navigate = useNavigate();
  const fullscreen = useIsFullscreen();
  const theme = useTheme();
  const lightMode = theme.palette.mode === 'light';

  if (!allowed || !data) return null;
  // Только то, чьё время по графику уже наступило
  const pending = data.tasks.filter(isOverdue);
  if (pending.length === 0) return null;

  const names = pending.map(t => {
    const name = t.objectName ?? t.title;
    return t.due > 1 ? `${name} (${Math.min(t.done, t.due)} из ${t.due})` : name;
  });

  return (
    <Box
      role="alert"
      sx={{
        position: 'sticky',
        top: fullscreen ? 0 : { xs: 60, md: 72 },
        zIndex: (t) => t.zIndex.appBar - 1,
        bgcolor: lightMode ? '#FFF5D8' : '#342B18',
        color: 'text.primary',
        borderLeft: `4px solid ${tokens.saffron}`,
        px: { xs: 2, sm: 3 },
        py: 0.75,
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        boxShadow: lightMode ? '0 2px 8px rgba(33,32,31,0.06)' : '0 2px 8px rgba(0,0,0,0.2)',
      }}
    >
      <HaccpIcon sx={{ flexShrink: 0, color: lightMode ? '#9A6800' : tokens.saffron }} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography sx={{ fontWeight: 700, lineHeight: 1.3 }}>
          ХАССП · пора заполнить: {pending.length}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.3 }} noWrap title={names.join(', ')}>
          {names.join(' · ')}
        </Typography>
      </Box>
      <Button
        variant="outlined"
        onClick={() => navigate('/haccp')}
        sx={{ borderColor: lightMode ? '#D5B45A' : '#8C7134', color: 'text.primary', flexShrink: 0, fontWeight: 700 }}
      >
        Открыть журналы
      </Button>
    </Box>
  );
};

export default HaccpReminder;
