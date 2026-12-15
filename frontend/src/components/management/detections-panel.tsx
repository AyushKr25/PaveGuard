'use client';

import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { managementFetch } from '@/lib/management-client';
import { formatDateTime } from '@/lib/utils';
import { CheckCircle2, Flag, Archive, Loader2, RotateCcw } from 'lucide-react';

interface ManagedDetection {
  id: string;
  user_id: string;
  severity_level: string;
  confidence: number;
  source: string;
  detection_type: string;
  status: string;
  created_at: string;
}

const STATUS_VARIANT: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  verified: 'default',
  flagged: 'destructive',
  archived: 'secondary',
  active: 'outline',
};

// Shared moderation table used by BOTH /manager and /admin (detections tab).
// Server enforces MANAGER-or-ADMIN on every call.
export function DetectionsPanel() {
  const { toast } = useToast();
  const [detections, setDetections] = React.useState<ManagedDetection[]>([]);
  const [filter, setFilter] = React.useState('all');
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const load = React.useCallback(async (status: string) => {
    setLoading(true);
    const res = await managementFetch<{ detections: ManagedDetection[] }>(
      `/api/manager/detections${status === 'all' ? '' : `?status=${status}`}`,
    );
    if (res.ok && res.data) setDetections(res.data.detections);
    else toast({ title: 'Failed to load detections', variant: 'destructive' });
    setLoading(false);
  }, [toast]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => void load(filter), 0);
    return () => window.clearTimeout(timer);
  }, [filter, load]);

  const moderate = async (id: string, status: string) => {
    setBusyId(id);
    const res = await managementFetch<{ detection?: { id: string; status: string }; error?: string }>(
      '/api/manager/detections',
      { method: 'PATCH', body: { id, status } },
    );
    if (res.ok) {
      setDetections((prev) => prev.map((d) => (d.id === id ? { ...d, status } : d)));
      toast({ title: `Detection ${status}`, description: `Status updated to ${status}.` });
    } else {
      toast({ title: 'Moderation failed', description: res.data?.error || `HTTP ${res.status}`, variant: 'destructive' });
    }
    setBusyId(null);
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle>All Detections (all users)</CardTitle>
          <CardDescription>Verify, flag, or archive detections across the platform.</CardDescription>
        </div>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="w-36" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {['all', 'active', 'verified', 'flagged', 'archived'].map((s) => (
              <SelectItem key={s} value={s}>{s === 'all' ? 'All statuses' : s}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="p-0">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading detections…
          </div>
        ) : detections.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">No detections match this filter.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Conf.</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>When</TableHead>
                <TableHead className="text-right">Moderation</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detections.map((d) => (
                <TableRow key={d.id}>
                  <TableCell><Badge variant="outline">{d.severity_level}</Badge></TableCell>
                  <TableCell>{(Number(d.confidence) * 100).toFixed(0)}%</TableCell>
                  <TableCell className="capitalize text-sm">{d.detection_type}</TableCell>
                  <TableCell><Badge variant={STATUS_VARIANT[d.status] || 'outline'}>{d.status}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDateTime(d.created_at)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {busyId === d.id ? <Loader2 className="h-4 w-4 animate-spin my-2" /> : (
                        <>
                          <Button variant="ghost" size="icon" title="Mark verified" aria-label="Mark verified"
                            onClick={() => moderate(d.id, 'verified')} disabled={d.status === 'verified'}>
                            <CheckCircle2 className="h-4 w-4 text-primary" />
                          </Button>
                          <Button variant="ghost" size="icon" title="Flag as incorrect" aria-label="Flag as incorrect"
                            onClick={() => moderate(d.id, 'flagged')} disabled={d.status === 'flagged'}>
                            <Flag className="h-4 w-4 text-destructive" />
                          </Button>
                          <Button variant="ghost" size="icon" title="Archive" aria-label="Archive"
                            onClick={() => moderate(d.id, 'archived')} disabled={d.status === 'archived'}>
                            <Archive className="h-4 w-4" />
                          </Button>
                          {d.status !== 'active' && (
                            <Button variant="ghost" size="icon" title="Reactivate" aria-label="Reactivate"
                              onClick={() => moderate(d.id, 'active')}>
                              <RotateCcw className="h-4 w-4" />
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
