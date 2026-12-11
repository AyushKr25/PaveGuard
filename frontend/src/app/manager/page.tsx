'use client';

import * as React from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { DetectionsPanel } from '@/components/management/detections-panel';
import { SessionsPanel } from '@/components/management/sessions-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { managementFetch } from '@/lib/management-client';
import { formatDateTime } from '@/lib/utils';
import { Loader2, Camera, AlertTriangle, ShieldAlert, Route, FileText } from 'lucide-react';

interface ManagerData {
  stats: {
    total_detections?: number;
    by_severity?: Record<string, number>;
    avg_confidence?: number;
    today_count?: number;
    recent_count?: number;
    pending_jobs?: number;
    failed_jobs?: number;
  };
  recentDetections: Array<{
    id: string; severity_level: string; confidence: number;
    source: string; detection_type: string; status: string; created_at: string;
  }>;
  sessionCount: number;
}

// MANAGER console (MANAGER or ADMIN): platform oversight + moderation.
// USER accounts get a clear 403 state; the API enforces the same boundary.
export default function ManagerPage() {
  const { toast } = useToast();
  const [data, setData] = React.useState<ManagerData | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [forbidden, setForbidden] = React.useState(false);

  React.useEffect(() => {
    (async () => {
      const res = await managementFetch<ManagerData>('/api/manager/stats');
      if (res.status === 403 || res.status === 401) {
        setForbidden(true);
      } else if (res.ok && res.data) {
        setData(res.data);
      } else {
        toast({ title: 'Failed to load manager data', variant: 'destructive' });
      }
      setIsLoading(false);
    })();
  }, [toast]);

  if (isLoading) {
    return (
      <AppShell>
        <div className="flex items-center justify-center py-24 text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin mr-2" /> Loading manager data…
        </div>
      </AppShell>
    );
  }

  if (forbidden) {
    return (
      <AppShell>
        <div className="text-center py-24 space-y-3">
          <ShieldAlert className="h-12 w-12 mx-auto text-destructive" />
          <p className="font-medium">Manager access required</p>
          <p className="text-sm text-muted-foreground">
            This console needs the MANAGER or ADMIN role. Ask an administrator to upgrade your account.
          </p>
        </div>
      </AppShell>
    );
  }

  if (!data) return null;
  const sev = data.stats.by_severity || {};

  return (
    <AppShell>
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Manager Console</h1>
          <p className="text-sm text-muted-foreground">
            Platform oversight: all users’ detections, verification workflow and sessions.
            User management, models and system settings live in the Admin panel.
          </p>
        </div>
        <Button variant="outline" asChild>
          <Link href="/reports"><FileText className="h-4 w-4 mr-2" /> Reports</Link>
        </Button>
      </div>

      <Tabs defaultValue="overview" className="space-y-6">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="detections">Detections</TabsTrigger>
          <TabsTrigger value="sessions">Sessions</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-6">
          <div className="grid gap-4 md:grid-cols-4">
            <Card>
              <CardContent className="p-6 flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Total Detections</p>
                  <p className="text-3xl font-bold">{data.stats.total_detections ?? 0}</p>
                </div>
                <Camera className="h-8 w-8 text-primary/60" />
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-6 flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Sessions</p>
                  <p className="text-3xl font-bold">{data.sessionCount}</p>
                </div>
                <Route className="h-8 w-8 text-primary/60" />
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-6 flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Detections (7 days)</p>
                  <p className="text-3xl font-bold">{data.stats.recent_count ?? 0}</p>
                </div>
                <Camera className="h-8 w-8 text-primary/60" />
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-6 flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Failed Jobs (7d)</p>
                  <p className="text-3xl font-bold">{data.stats.failed_jobs ?? 0}</p>
                </div>
                <AlertTriangle className="h-8 w-8 text-destructive/60" />
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Severity Distribution</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                {(['LOW', 'MODERATE', 'HIGH', 'CRITICAL'] as const).map((level) => {
                  const value = sev[level] || 0;
                  const total = data.stats.total_detections || 1;
                  return (
                    <div key={level} className="flex items-center gap-3">
                      <span className="text-sm w-20">{level}</span>
                      <div className="flex-1 h-2 rounded bg-muted overflow-hidden">
                        <div className="h-full bg-primary" style={{ width: `${(value / total) * 100}%` }} />
                      </div>
                      <span className="text-sm text-muted-foreground w-10 text-right">{value}</span>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Recent Detections</CardTitle>
                <CardDescription>Latest across all users — moderate them in the Detections tab.</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Severity</TableHead>
                      <TableHead>Conf.</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>When</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.recentDetections.map((d) => (
                      <TableRow key={d.id}>
                        <TableCell><Badge variant="outline">{d.severity_level}</Badge></TableCell>
                        <TableCell>{(Number(d.confidence) * 100).toFixed(0)}%</TableCell>
                        <TableCell><Badge variant={d.status === 'verified' ? 'default' : 'outline'}>{d.status}</Badge></TableCell>
                        <TableCell className="text-xs text-muted-foreground">{formatDateTime(d.created_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="detections"><DetectionsPanel /></TabsContent>
        <TabsContent value="sessions"><SessionsPanel /></TabsContent>
      </Tabs>
    </AppShell>
  );
}
