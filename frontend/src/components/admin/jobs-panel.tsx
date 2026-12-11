'use client';

import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { managementFetch } from '@/lib/management-client';
import { formatDateTime } from '@/lib/utils';
import { Loader2 } from 'lucide-react';

interface AdminJob {
  id: string;
  user_id: string;
  job_type: string;
  status: string;
  progress: number;
  error_message: string | null;
  created_at: string;
}

const VARIANT: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  completed: 'default',
  failed: 'destructive',
  cancelled: 'secondary',
  processing: 'outline',
  queued: 'outline',
};

// ADMIN-only: processing job registry across all users.
export function JobsPanel() {
  const { toast } = useToast();
  const [jobs, setJobs] = React.useState<AdminJob[]>([]);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    (async () => {
      const res = await managementFetch<{ jobs: AdminJob[] }>('/api/admin/jobs');
      if (res.ok && res.data) setJobs(res.data.jobs);
      else toast({ title: 'Failed to load jobs', variant: 'destructive' });
      setLoading(false);
    })();
  }, [toast]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Processing Jobs</CardTitle>
        <CardDescription>Video, batch, export and training jobs across all users.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading jobs…
          </div>
        ) : jobs.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">No jobs recorded.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Progress</TableHead>
                <TableHead>Error</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.map((j) => (
                <TableRow key={j.id}>
                  <TableCell className="capitalize text-sm">{j.job_type}</TableCell>
                  <TableCell><Badge variant={VARIANT[j.status] || 'outline'}>{j.status}</Badge></TableCell>
                  <TableCell>{j.progress ?? 0}%</TableCell>
                  <TableCell className="max-w-56 truncate text-xs text-muted-foreground">{j.error_message || '—'}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDateTime(j.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
