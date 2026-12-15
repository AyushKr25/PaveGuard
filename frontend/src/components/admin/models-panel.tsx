'use client';

import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { managementFetch } from '@/lib/management-client';
import { formatDateTime } from '@/lib/utils';
import { Loader2, PlusCircle } from 'lucide-react';

interface ModelVersion {
  id: string;
  name: string;
  version: string;
  task: string;
  weights_path: string | null;
  is_active: boolean;
  created_at: string;
}

// ADMIN-only: model registry — register versions and flip the active flag.
// Activating one model deactivates all others (single-active invariant in the
// API route). Deploying weights to the AI service itself remains a server task.
export function ModelsPanel() {
  const { toast } = useToast();
  const [models, setModels] = React.useState<ModelVersion[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [form, setForm] = React.useState({ name: '', version: '', weights_path: '' });

  const load = React.useCallback(async () => {
    const res = await managementFetch<{ models: ModelVersion[] }>('/api/admin/models');
    if (res.ok && res.data) setModels(res.data.models);
    else toast({ title: 'Failed to load models', variant: 'destructive' });
    setLoading(false);
  }, [toast]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const activate = async (id: string, is_active: boolean) => {
    const res = await managementFetch<{ error?: string }>('/api/admin/models', {
      method: 'PATCH', body: { id, is_active },
    });
    if (res.ok) {
      toast({ title: is_active ? 'Model activated' : 'Model deactivated' });
      load();
    } else {
      toast({ title: 'Update failed', description: res.data?.error, variant: 'destructive' });
    }
  };

  const register = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const res = await managementFetch<{ error?: string }>('/api/admin/models', {
      method: 'POST',
      body: { name: form.name, version: form.version, weights_path: form.weights_path, task: 'detect' },
    });
    if (res.ok) {
      toast({ title: 'Model registered' });
      setForm({ name: '', version: '', weights_path: '' });
      load();
    } else {
      toast({ title: 'Registration failed', description: res.data?.error, variant: 'destructive' });
    }
    setBusy(false);
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Model Registry</CardTitle>
          <CardDescription>Every trained model version. Exactly one can be active.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading models…
            </div>
          ) : models.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">No model versions registered yet — add the first one below.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead>Task</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Registered</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {models.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="text-sm font-medium">{m.name}</TableCell>
                    <TableCell className="text-sm">{m.version}</TableCell>
                    <TableCell className="text-sm">{m.task}</TableCell>
                    <TableCell><Badge variant={m.is_active ? 'default' : 'outline'}>{m.is_active ? 'active' : 'inactive'}</Badge></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatDateTime(m.created_at)}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => activate(m.id, !m.is_active)}>
                        {m.is_active ? 'Deactivate' : 'Set active'}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Register Model Version</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={register} className="grid gap-4 md:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="model-name">Name</Label>
              <Input id="model-name" placeholder="yolo11m" required
                value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="model-version">Version</Label>
              <Input id="model-version" placeholder="v2.0.0" required
                value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="model-weights">Weights path</Label>
              <Input id="model-weights" placeholder="models/best.pt"
                value={form.weights_path} onChange={(e) => setForm({ ...form, weights_path: e.target.value })} />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={busy} className="w-full">
                {busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <PlusCircle className="h-4 w-4 mr-2" />}
                Register
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
