'use client';

import * as React from 'react';
import { createBrowserSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { ThemeProvider } from 'next-themes';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';

export function Providers({ children, nonce }: { children: React.ReactNode; nonce?: string }) {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Avoid refetch storms (and the UI lag they cause) every time the
            // window regains focus or the route changes
            refetchOnWindowFocus: false,
            staleTime: 30_000,
            retry: 1,
          },
        },
      })
  );

  React.useEffect(() => {
    if (!isSupabaseConfigured()) return;
    let current: string | null = null;
    const { data: { subscription } } = createBrowserSupabaseClient().auth.onAuthStateChange((_event, session) => {
      const next = session?.user.id ?? null;
      if (current && current !== next) {
        queryClient.clear();
        if (!window.location.pathname.startsWith('/auth/')) {
          window.location.replace(next ? '/dashboard' : '/');
        }
      }
      current = next;
    });
    return () => subscription.unsubscribe();
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem nonce={nonce}>
        <TooltipProvider>
          {children}
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}