import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { Toaster } from '@/components/ui/sonner';
import { useAppState, useManager } from '@/hooks/useAppState';

/**
 * Shows the session manager's notices as toasts. The manager stays the source of truth: it
 * decides when a notice expires, and closing a toast dismisses the notice there.
 */
export function NoticeToasts() {
  const manager = useManager();
  const notices = useAppState((s) => s.notices);
  const shown = useRef(new Set<string>());

  useEffect(() => {
    const current = new Set(notices.map((n) => n.id));
    for (const n of notices) {
      if (shown.current.has(n.id)) continue;
      shown.current.add(n.id);
      const show = n.kind === 'success' ? toast.success : n.kind === 'error' ? toast.error : n.kind === 'warning' ? toast.warning : toast.info;
      show(n.text, {
        id: n.id,
        className: `notice notice-${n.kind}`,
        duration: Infinity,
        closeButton: true,
        onDismiss: () => manager.dismissNotice(n.id),
      });
    }
    for (const id of shown.current) {
      if (!current.has(id)) {
        toast.dismiss(id);
        shown.current.delete(id);
      }
    }
  }, [notices, manager]);

  return <Toaster position="top-center" offset={{ top: 64 }} mobileOffset={{ top: 64 }} visibleToasts={3} />;
}
