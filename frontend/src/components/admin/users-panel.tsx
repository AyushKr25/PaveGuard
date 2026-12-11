'use client';

import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { managementFetch } from '@/lib/management-client';
import { ROLES, ROLE_DESCRIPTION, type Role } from '@/lib/roles';
import { formatDateTime } from '@/lib/utils';
import { Loader2 } from 'lucide-react';

interface ManagedUser {
  id: string;
  email: string;
  full_name: string | null;
  role: Role;
  created_at: string;
}

// ADMIN-only: full user directory with role management.
// Guards (self-change, last-admin demotion) are enforced by the API route.
export function UsersPanel({ currentUserId }: { currentUserId: string | null }) {
  const { toast } = useToast();
  const [users, setUsers] = React.useState<ManagedUser[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  React.useEffect(() => {
    (async () => {
      const res = await managementFetch<{ users: ManagedUser[] }>('/api/admin/users');
      if (res.ok && res.data) setUsers(res.data.users);
      else toast({ title: 'Failed to load users', variant: 'destructive' });
      setLoading(false);
    })();
  }, [toast]);

  const changeRole = async (userId: string, role: Role) => {
    setBusyId(userId);
    const res = await managementFetch<{ user?: ManagedUser; error?: string }>(
      '/api/admin/users',
      { method: 'PATCH', body: { userId, role } },
    );
    if (res.ok && res.data?.user) {
      setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, role } : u)));
      toast({ title: 'Role updated', description: `${res.data.user.email} is now ${role}.` });
    } else {
      toast({ title: 'Role change rejected', description: res.data?.error || `HTTP ${res.status}`, variant: 'destructive' });
    }
    setBusyId(null);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Users & Roles</CardTitle>
        <CardDescription>
          USER — own data only · MANAGER — oversight & moderation · ADMIN — full control.
          You cannot change your own role, and the last ADMIN cannot be demoted.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading users…
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="text-right">Role</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="text-sm">
                    {u.email} {u.id === currentUserId && <Badge variant="secondary" className="ml-2">you</Badge>}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{u.full_name || '—'}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDateTime(u.created_at)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      {busyId === u.id && <Loader2 className="h-4 w-4 animate-spin" />}
                      <Select value={u.role} onValueChange={(r) => changeRole(u.id, r as Role)} disabled={busyId === u.id}>
                        <SelectTrigger className="w-36" aria-label={`Role for ${u.email}`} title={ROLE_DESCRIPTION[u.role]}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ROLES.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                        </SelectContent>
                      </Select>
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
