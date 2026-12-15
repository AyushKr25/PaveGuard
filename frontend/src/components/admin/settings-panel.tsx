'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { managementFetch } from '@/lib/management-client';
import { formatDateTime } from '@/lib/utils';
import { Loader2, Save, PlusCircle } from 'lucide-react';

interface SystemSetting {
  id: string;
  key: string;
  value: unknown;
  description: string | null;
  is_public: boolean;
  updated_at: string;
}

// ADMIN-only: platform-wide system settings (JSON values, keyed).
export function SettingsPanel() {
  const { toast } = useToast();
  const [settings, setSettings] = React.useState<SystemSetting[]>([]);
  const [drafts, setDrafts] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(true);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [newKey, setNewKey] = React.useState('');
  const [newValue, setNewValue] = React.useState('');

  const load = React.useCallback(async () => {
    const res = await managementFetch<{ settings: SystemSetting[] }>('/api/admin/settings');
    if (res.ok && res.data) {
      setSettings(res.data.settings);
      const d: Record<string, string> = {};
      res.data.settings.forEach((s) => { d[s.key] = JSON.stringify(s.value); });
      setDrafts(d);
    } else {
      toast({ title: 'Failed to load settings', variant: 'destructive' });
    }
    setLoading(false);
  }, [toast]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const save = async (key: string, rawValue: string) => {
    let value: unknown;
    try { value = JSON.parse(rawValue); } catch {
      toast({ title: 'Invalid JSON value', description: 'Use e.g. true, 0.2, "text", or {"a":1}.', variant: 'destructive' });
      return;
    }
    setBusyKey(key);
    const res = await managementFetch<{ error?: string }>('/api/admin/settings', {
      method: 'PATCH', body: { key, value },
    });
    if (res.ok) toast({ title: 'Setting saved', description: key });
    else toast({ title: 'Save failed', description: res.data?.error, variant: 'destructive' });
    setBusyKey(null);
    load();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>System Settings</CardTitle>
        <CardDescription>Platform-wide key/value configuration. Values are JSON (e.g. true, 0.2, &quot;text&quot;).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading settings…
          </div>
        ) : (
          <>
            {settings.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Key</TableHead>
                    <TableHead>Value (JSON)</TableHead>
                    <TableHead>Updated</TableHead>
                    <TableHead className="text-right">Save</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {settings.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="text-sm font-medium">
                        {s.key}
                        {s.description && <p className="text-xs font-normal text-muted-foreground">{s.description}</p>}
                      </TableCell>
                      <TableCell>
                        <Input value={drafts[s.key] ?? ''} aria-label={`Value for ${s.key}`}
                          onChange={(e) => setDrafts({ ...drafts, [s.key]: e.target.value })} />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{formatDateTime(s.updated_at)}</TableCell>
                      <TableCell className="text-right">
                        <Button variant="outline" size="sm" onClick={() => save(s.key, drafts[s.key])} disabled={busyKey === s.key}>
                          {busyKey === s.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <form
              onSubmit={(e) => { e.preventDefault(); if (newKey) save(newKey, newValue || 'null'); }}
              className="grid gap-4 md:grid-cols-3 border-t pt-4"
            >
              <div className="space-y-1.5">
                <Label htmlFor="new-setting-key">New setting key</Label>
                <Input id="new-setting-key" placeholder="feature_flag" value={newKey}
                  onChange={(e) => setNewKey(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-setting-value">Value (JSON)</Label>
                <Input id="new-setting-value" placeholder="true" value={newValue}
                  onChange={(e) => setNewValue(e.target.value)} />
              </div>
              <div className="flex items-end">
                <Button type="submit" variant="outline" className="w-full">
                  <PlusCircle className="h-4 w-4 mr-2" /> Add setting
                </Button>
              </div>
            </form>
          </>
        )}
      </CardContent>
    </Card>
  );
}
