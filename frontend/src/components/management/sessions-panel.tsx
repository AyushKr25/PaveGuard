'use client';

import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { managementFetch } from '@/lib/management-client';
import { formatDateTime } from '@/lib/utils';
import { Loader2 } from 'lucide-react';

interface ManagedSession {
  id: string;
  user_id: string;
  session_type: string;
  status: string;
  total_frames: number;
  processed_frames: number;
  total_detections: number;
  unique_potholes: number;
  started_at: string;
}

// Shared sessions table for /manager and /admin. MANAGER-or-ADMIN enforced
// server-side.
export function SessionsPanel() {
  const { toast } = useToast();
  const [sessions, setSessions] = React.useState<ManagedSession[]>([]);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    (async () => {
      const res = await managementFetch<{ sessions: ManagedSession[] }>('/api/manager/sessions');
      if (res.ok && res.data) setSessions(res.data.sessions);
      else toast({ title: 'Failed to load sessions', variant: 'destructive' });
      setLoading(false);
    })();
  }, [toast]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Detection Sessions (all users)</CardTitle>
        <CardDescription>Live camera and video processing sessions across the platform.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading sessions…
          </div>
        ) : sessions.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">No sessions recorded yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Frames</TableHead>
                <TableHead>Detections</TableHead>
                <TableHead>Unique</TableHead>
                <TableHead>Started</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="capitalize text-sm">{s.session_type}</TableCell>
                  <TableCell><Badge variant={s.status === 'completed' ? 'default' : 'outline'}>{s.status}</Badge></TableCell>
                  <TableCell>{s.processed_frames}/{s.total_frames}</TableCell>
                  <TableCell>{s.total_detections}</TableCell>
                  <TableCell>{s.unique_potholes}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDateTime(s.started_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
