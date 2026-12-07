import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from './client';

interface TBankSettings {
  enabled: boolean;
  configured: boolean;
  accountNumber: string;
  hasToken: boolean;
}

const path = '/api/settings/tbank-drafts';
const queryKey = ['tbank-draft-settings'];

export const useTBankSettings = () =>
  useQuery({ queryKey, queryFn: () => apiClient.get<TBankSettings>(path).then(r => r.data), retry: false });

export const useSaveTBankSettings = () => {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (input: { enabled: boolean; accountNumber: string; token?: string }) =>
      apiClient.put<TBankSettings>(path, input).then(r => r.data),
    onSuccess: value => {
      cache.setQueryData(queryKey, value);
      void cache.invalidateQueries({ queryKey: ['tbank-draft'] });
    },
  });
};
