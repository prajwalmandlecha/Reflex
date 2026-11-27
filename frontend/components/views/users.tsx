'use client';

import { useState, useEffect, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';
import type { PlatformUser, UserRole } from '@/lib/types';
import { useAuth } from '@/lib/auth-context';
import { useToast } from '@/hooks/use-toast';
import { Panel } from '@/components/gov/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  UserPlus,
  Shield,
  ShieldCheck,
  Search,
  Key,
  Ban,
  CheckCircle,
  Trash2,
  RefreshCw,
  Info,
  AlertCircle,
} from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export function UsersView() {
  const { user: currentUser } = useAuth();
  const { toast } = useToast();
  const [users, setUsers] = useState<PlatformUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<'directory' | 'matrix'>('directory');
  const [roleMatrix, setRoleMatrix] = useState<any[]>([]);

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [resetTarget, setResetTarget] = useState<{ id: string; email: string } | null>(null);

  // Add User Form State
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('operator');
  const [formError, setFormError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Reset Password Form State
  const [resetNewPass, setResetNewPass] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);

  // Confirmation dialog state (replaces window.confirm — same dialog language
  // as the rest of the console for destructive actions)
  const [pendingAction, setPendingAction] = useState<
    { type: 'suspend' | 'activate' | 'delete'; userId: string; email: string } | null
  >(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.getUsers({
        query: searchQuery || undefined,
        role: roleFilter !== 'all' ? roleFilter : undefined,
      });
      setUsers(data || []);
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load users');
    } finally {
      setLoading(false);
    }
  }, [searchQuery, roleFilter]);

  const loadMatrix = useCallback(async () => {
    try {
      const res = await api.getRolePermissionsMatrix();
      if (res && res.roles) setRoleMatrix(res.roles);
    } catch (err) {
      console.error('Failed to load matrix:', err);
    }
  }, []);

  useEffect(() => {
    loadUsers();
    loadMatrix();
  }, [loadUsers, loadMatrix]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim() || !newName.trim() || !newPassword) {
      setFormError('Please fill out all required fields.');
      return;
    }
    setFormError(null);
    setActionLoading(true);
    try {
      await api.createUser({
        email: newEmail.trim(),
        full_name: newName.trim(),
        password: newPassword,
        role: newRole,
      });
      toast({ title: 'User created', description: newEmail.trim() });
      setShowAddModal(false);
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setNewRole('operator');
      loadUsers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to create user');
    } finally {
      setActionLoading(false);
    }
  };

  const handleUpdateRole = async (userId: string, role: UserRole) => {
    try {
      await api.updateUser(userId, { role });
      toast({ title: 'Role updated', description: `Assigned role: ${role}` });
      loadUsers();
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Failed to update role',
        description: err.message || 'Unknown error',
      });
    }
  };

  const handleToggleSuspend = (userId: string, currentStatus: string) => {
    setPendingAction({
      type: currentStatus === 'active' ? 'suspend' : 'activate',
      userId,
      email: users.find((u) => u.id === userId)?.email || 'this user',
    });
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (!resetNewPass.trim()) {
      setResetError('Enter a new password.');
      return;
    }
    setResetError(null);
    setActionLoading(true);
    try {
      await api.resetUserPassword(resetTarget.id, resetNewPass);
      toast({ title: 'Password reset', description: `Sessions revoked for ${resetTarget.email}` });
      setResetTarget(null);
      setResetNewPass('');
    } catch (err: any) {
      setResetError(err.message || 'Failed to reset password');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeleteUser = (userId: string, email: string) => {
    setPendingAction({ type: 'delete', userId, email });
  };

  const getRoleBadge = (role: UserRole) => {
    switch (role) {
      case 'admin':
        return (
          <span className="px-2 py-0.5 rounded border border-blue-500/30 bg-blue-500/10 text-blue-400 font-mono text-[11px] font-semibold flex items-center gap-1 w-fit">
            <ShieldCheck className="w-3 h-3" /> Admin
          </span>
        );
      case 'operator':
        return (
          <span className="px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 font-mono text-[11px] font-semibold flex items-center gap-1 w-fit">
            <Shield className="w-3 h-3" /> Operator
          </span>
        );
      case 'auditor':
        return (
          <span className="px-2 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-400 font-mono text-[11px] font-semibold flex items-center gap-1 w-fit">
            <Info className="w-3 h-3" /> Auditor
          </span>
        );
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4 font-sans">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink-primary">
            User &amp; Access Management
          </h2>
          <p className="text-xs text-ink-secondary mt-0.5">
            Manage platform accounts, role assignments, and permissions.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0b1018] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('directory')}
              className={cn(
                'rounded-md px-3 py-1 font-medium transition-colors cursor-pointer',
                activeTab === 'directory'
                  ? 'bg-accent/15 text-accent'
                  : 'text-ink-secondary hover:text-ink-primary'
              )}
            >
              Directory ({users.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('matrix')}
              className={cn(
                'rounded-md px-3 py-1 font-medium transition-colors cursor-pointer',
                activeTab === 'matrix'
                  ? 'bg-accent/15 text-accent'
                  : 'text-ink-secondary hover:text-ink-primary'
              )}
            >
              Role Permissions
            </button>
          </div>

          <Button
            onClick={() => {
              setFormError(null);
              setShowAddModal(true);
            }}
            className="border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 font-mono text-xs cursor-pointer"
          >
            <UserPlus className="mr-1.5 h-3.5 w-3.5" />
            Create user
          </Button>
        </div>
      </div>

      {activeTab === 'directory' ? (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-ink-secondary absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                type="text"
                placeholder="Search by name or email…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="border-white/[0.08] bg-white/[0.02] pl-9 font-mono text-xs placeholder:text-ink-secondary/50"
              />
            </div>

            <div className="flex items-center gap-2">
              <Select value={roleFilter} onValueChange={setRoleFilter}>
                <SelectTrigger className="h-9 w-[140px] border-white/[0.08] bg-white/[0.02] font-mono text-xs">
                  <SelectValue placeholder="All roles" />
                </SelectTrigger>
                <SelectContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary font-mono text-xs">
                  <SelectItem value="all">All roles</SelectItem>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="operator">Operator</SelectItem>
                  <SelectItem value="auditor">Auditor</SelectItem>
                </SelectContent>
              </Select>

              <button
                type="button"
                onClick={loadUsers}
                className="h-9 w-9 flex items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.02] text-ink-secondary hover:text-ink-primary hover:bg-white/[0.05] transition-colors cursor-pointer"
                title="Refresh"
                aria-label="Refresh users"
              >
                <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
              </button>
            </div>
          </div>

          {/* Users Table */}
          <Panel className="overflow-hidden">
            {loadError ? (
              <div className="m-4 flex items-center justify-between gap-2 rounded-xl border border-signal-stopped/30 bg-signal-stopped/10 p-3 font-mono text-xs text-signal-stopped">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{loadError}</span>
                </div>
                <button
                  type="button"
                  onClick={loadUsers}
                  className="rounded border border-signal-stopped/30 px-2.5 py-1 text-[11px] hover:bg-signal-stopped/20 cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : loading ? (
              <div className="p-8 text-center font-mono text-xs text-ink-secondary">Loading users...</div>
            ) : users.length === 0 ? (
              <div className="flex flex-col items-center gap-2.5 p-8 text-center">
                <p className="font-mono text-xs text-ink-secondary">
                  No users match your filters.
                </p>
                {(searchQuery !== '' || roleFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setRoleFilter('all');
                    }}
                    className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1 font-mono text-xs text-ink-primary hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-ink-secondary">
                      <th className="py-2.5 px-4 font-medium">User Identity</th>
                      <th className="py-2.5 px-4 font-medium">System Role</th>
                      <th className="py-2.5 px-4 font-medium">Status</th>
                      <th className="py-2.5 px-4 font-medium">Last Login</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-medium text-ink-primary">{u.full_name}</div>
                          <div className="font-mono text-[11px] text-ink-secondary">{u.email}</div>
                        </td>
                        <td className="py-3 px-4">{getRoleBadge(u.role)}</td>
                        <td className="py-3 px-4 font-mono">
                          {u.status === 'active' ? (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 text-[11px]">
                              Active
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-rose-500/10 border border-rose-500/25 text-rose-400 text-[11px]">
                              Suspended
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-ink-secondary">
                          {u.last_login_at
                            ? new Date(u.last_login_at).toLocaleString()
                            : 'Never'}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <select
                              value={u.role}
                              onChange={(e) => handleUpdateRole(u.id, e.target.value as UserRole)}
                              disabled={u.id === currentUser?.id}
                              className="h-7 rounded border border-white/[0.08] bg-white/[0.03] px-2 text-[11px] font-mono text-ink-primary disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                              title={u.id === currentUser?.id ? 'You cannot change your own role' : 'Change Role'}
                              aria-label={`Role for ${u.email}`}
                            >
                              <option value="admin" className="bg-[#0b1018]">Admin</option>
                              <option value="operator" className="bg-[#0b1018]">Operator</option>
                              <option value="auditor" className="bg-[#0b1018]">Auditor</option>
                            </select>

                            <button
                              type="button"
                              onClick={() => {
                                setResetNewPass('');
                                setResetError(null);
                                setResetTarget({ id: u.id, email: u.email });
                              }}
                              className="h-7 w-7 flex items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] text-ink-secondary hover:text-accent hover:border-accent/30 transition-colors cursor-pointer"
                              title="Reset Password"
                              aria-label={`Reset password for ${u.email}`}
                            >
                              <Key className="w-3.5 h-3.5" />
                            </button>

                            {u.id !== currentUser?.id ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleToggleSuspend(u.id, u.status)}
                                  className={cn(
                                    'h-7 w-7 flex items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] transition-colors cursor-pointer',
                                    u.status === 'active'
                                      ? 'text-ink-secondary hover:text-amber-400 hover:border-amber-400/30'
                                      : 'text-amber-400 hover:text-emerald-400 hover:border-emerald-400/30'
                                  )}
                                  title={u.status === 'active' ? 'Suspend Account' : 'Reactivate Account'}
                                  aria-label={u.status === 'active' ? `Suspend ${u.email}` : `Reactivate ${u.email}`}
                                >
                                  {u.status === 'active' ? (
                                    <Ban className="w-3.5 h-3.5" />
                                  ) : (
                                    <CheckCircle className="w-3.5 h-3.5" />
                                  )}
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleDeleteUser(u.id, u.email)}
                                  className="h-7 w-7 flex items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] text-ink-secondary hover:text-rose-400 hover:border-rose-400/30 transition-colors cursor-pointer"
                                  title="Delete User"
                                  aria-label={`Delete ${u.email}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            ) : (
                              <>
                                <span className="h-7 w-7" aria-hidden="true" />
                                <span className="h-7 w-7" aria-hidden="true" />
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      ) : (
        /* Role Permissions Matrix View */
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {roleMatrix.map((r) => (
            <Panel key={r.id} className="p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-white/[0.06] pb-3">
                <h3 className="text-sm font-semibold text-ink-primary">{r.name}</h3>
                {getRoleBadge(r.id)}
              </div>
              <p className="text-xs text-ink-secondary leading-relaxed">{r.description}</p>
              <div className="pt-1">
                <div className="text-[11px] uppercase tracking-wider text-ink-secondary mb-2 font-medium">
                  Granted Permissions ({r.permissions.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {r.permissions.map((p: string) => (
                    <span
                      key={p}
                      className="px-1.5 py-0.5 rounded bg-white/[0.03] border border-white/[0.08] text-[11px] font-mono text-ink-secondary"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            </Panel>
          ))}
        </div>
      )}

      {/* Add User Modal */}
      <Dialog open={showAddModal} onOpenChange={(open) => {
        setShowAddModal(open);
        if (!open) setFormError(null);
      }}>
        <DialogContent className="max-w-md border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary">
          <DialogHeader>
            <DialogTitle className="text-sm font-semibold text-ink-primary flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-accent" />
              Create User
            </DialogTitle>
          </DialogHeader>

          {formError && (
            <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 font-mono text-xs">
              {formError}
            </div>
          )}

          <form onSubmit={handleCreateUser} className="space-y-4 text-xs">
            <div>
              <label className="block text-ink-secondary mb-1">Full Name</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Sarah Connor"
                className="w-full h-9 bg-white/[0.03] border border-white/[0.08] rounded-lg px-3 font-mono text-xs text-ink-primary focus:outline-none focus:border-accent/60"
                required
              />
            </div>

            <div>
              <label className="block text-ink-secondary mb-1">Work Email</label>
              <input
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="sarah@reflex.local"
                className="w-full h-9 bg-white/[0.03] border border-white/[0.08] rounded-lg px-3 font-mono text-xs text-ink-primary focus:outline-none focus:border-accent/60"
                required
              />
            </div>

            <div>
              <label className="block text-ink-secondary mb-1">Initial Password</label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full h-9 bg-white/[0.03] border border-white/[0.08] rounded-lg px-3 font-mono text-xs text-ink-primary focus:outline-none focus:border-accent/60"
                required
              />
            </div>

            <div>
              <label className="block text-ink-secondary mb-1">Role</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full h-9 bg-white/[0.03] border border-white/[0.08] rounded-lg px-3 font-mono text-xs text-ink-primary focus:outline-none focus:border-accent/60"
              >
                <option value="admin" className="bg-[#0b1018]">Admin (Full Control)</option>
                <option value="operator" className="bg-[#0b1018]">Operator (Governance &amp; Fleet Ops)</option>
                <option value="auditor" className="bg-[#0b1018]">Auditor (Read-Only Compliance)</option>
              </select>
            </div>

            <div className="pt-3 flex justify-end gap-2 border-t border-white/[0.06]">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setShowAddModal(false)}
                className="border border-white/[0.08] text-ink-secondary hover:text-ink-primary hover:bg-white/[0.05] text-xs cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={actionLoading}
                className="border border-accent/30 bg-accent/15 text-accent hover:bg-accent/25 text-xs font-mono cursor-pointer disabled:opacity-50"
              >
                {actionLoading ? 'Creating...' : 'Create Account'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reset Password Modal */}
      <Dialog open={!!resetTarget} onOpenChange={(open) => {
        if (!open) {
          setResetTarget(null);
          setResetNewPass('');
          setResetError(null);
        }
      }}>
        <DialogContent className="max-w-sm border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary">
          <DialogHeader>
            <DialogTitle className="text-sm font-semibold text-ink-primary">
              Reset Password
            </DialogTitle>
          </DialogHeader>
          {resetTarget && (
            <p className="text-xs text-ink-secondary -mt-1">
              Target account: <span className="font-mono text-ink-primary">{resetTarget.email}</span>
            </p>
          )}
          {resetError && (
            <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 font-mono text-xs">
              {resetError}
            </div>
          )}
          <form onSubmit={handleResetPassword} className="space-y-4 text-xs">
            <div>
              <label className="block text-ink-secondary mb-1">New Password</label>
              <input
                type="password"
                value={resetNewPass}
                onChange={(e) => {
                  setResetNewPass(e.target.value);
                  setResetError(null);
                }}
                placeholder="Enter new password"
                className="w-full h-9 bg-white/[0.03] border border-white/[0.08] rounded-lg px-3 font-mono text-xs text-ink-primary focus:outline-none focus:border-accent/60"
                required
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setResetTarget(null);
                  setResetNewPass('');
                  setResetError(null);
                }}
                className="border border-white/[0.08] text-ink-secondary hover:text-ink-primary hover:bg-white/[0.05] text-xs cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={actionLoading}
                className="border border-accent/30 bg-accent/15 text-accent hover:bg-accent/25 text-xs font-mono cursor-pointer disabled:opacity-50"
              >
                {actionLoading ? 'Resetting…' : 'Reset Password'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Destructive-action confirmation — replaces window.confirm */}
      <AlertDialog open={!!pendingAction} onOpenChange={(open) => !open && setPendingAction(null)}>
        <AlertDialogContent className="border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-mono text-sm text-rose-400">
              {pendingAction?.type === 'delete'
                ? `Delete user '${pendingAction?.email}'?`
                : `${pendingAction?.type === 'suspend' ? 'Suspend' : 'Re-activate'} '${pendingAction?.email}'?`}
            </AlertDialogTitle>
            <AlertDialogDescription className="font-sans text-xs text-ink-secondary">
              {pendingAction?.type === 'delete'
                ? 'This permanently removes the user and revokes all their sessions. This cannot be undone.'
                : pendingAction?.type === 'suspend'
                  ? 'The user will be signed out and unable to log in until re-activated.'
                  : 'The user will be able to sign in again with their existing credentials.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-white/[0.08] bg-transparent font-mono text-xs text-ink-secondary hover:bg-white/[0.04] hover:text-ink-primary cursor-pointer">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 font-mono text-xs text-white hover:bg-rose-500 cursor-pointer"
              onClick={async () => {
                if (!pendingAction) return;
                try {
                  if (pendingAction.type === 'delete') {
                    await api.deleteUser(pendingAction.userId);
                    toast({ title: 'User deleted', description: pendingAction.email });
                  } else {
                    await api.suspendUser(pendingAction.userId, pendingAction.type);
                    toast({
                      title: pendingAction.type === 'suspend' ? 'User suspended' : 'User reactivated',
                      description: pendingAction.email,
                    });
                  }
                  loadUsers();
                } catch (err: any) {
                  toast({
                    variant: 'destructive',
                    title: 'Action failed',
                    description: err.message || 'Unknown error',
                  });
                } finally {
                  setPendingAction(null);
                }
              }}
            >
              {pendingAction?.type === 'delete' ? 'Delete user' : 'Confirm'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
