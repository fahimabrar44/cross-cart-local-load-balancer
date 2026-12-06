import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Toaster } from '@/components/ui/sonner';

type Tone = 'success' | 'error' | 'warning' | 'info';

interface ToastContextValue {
  push: (message: string, tone?: Tone) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const push = useCallback((message: string, tone: Tone = 'success') => {
    if (tone === 'error') {
      toast.error(message);
      return;
    }
    if (tone === 'warning') {
      toast.warning(message);
      return;
    }
    if (tone === 'info') {
      toast.info(message);
      return;
    }
    toast.success(message);
  }, []);

  const value = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Toaster />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside ToastProvider');
  return context;
}
