"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Search, Shield, ShieldOff, ChevronLeft, ChevronRight, Archive, ArchiveRestore } from "lucide-react";
import { api } from "../../../../src/lib/api-client";
import { ArchiveUserDialog } from "../../../../src/components/admin/ArchiveUserDialog";
import { UnarchiveUserDialog } from "../../../../src/components/admin/UnarchiveUserDialog";

type User = {
  id: string;
  email: string;
  name: string | null;
  isSystemAdmin: boolean;
  deletedAt: string | null;
  createdAt: string;
  _count: { memberships: number; createdTasks: number };
};

type Meta = { total: number; limit: number; offset: number };

const LIMIT = 50;

export default function AdminUsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [meta, setMeta] = useState<Meta>({ total: 0, limit: LIMIT, offset: 0 });
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [archivingUser, setArchivingUser] = useState<User | null>(null);
  const [unarchivingUser, setUnarchivingUser] = useState<User | null>(null);
  const usersHeadingRef = useRef<HTMLHeadingElement>(null);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchUsers = useCallback(async (offset: number, searchQuery: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        limit: String(LIMIT),
        offset: String(offset),
      });
      if (searchQuery) params.set("search", searchQuery);

      const data = await api.get<{ users: User[]; meta: Meta }>(
        `/admin/users?${params.toString()}`
      );
      setUsers(data.users);
      setMeta(data.meta);
    } catch {
      // Error handled by api-client
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchUsers(0, debouncedSearch);
  }, [debouncedSearch, fetchUsers]);

  const handleToggleAdmin = async (user: User) => {
    setTogglingId(user.id);
    try {
      await api.patch(`/admin/users/${user.id}`, {
        isSystemAdmin: !user.isSystemAdmin,
      });
      await fetchUsers(meta.offset, debouncedSearch);
    } catch {
      // Error handled by api-client
    } finally {
      setTogglingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(meta.total / LIMIT));
  const currentPage = Math.floor(meta.offset / LIMIT) + 1;

  return (
    <div className="p-8 max-w-[1200px]">
      <div className="mb-6">
        <h1 ref={usersHeadingRef} tabIndex={-1} className="text-xl font-semibold text-text outline-none">
          Users
        </h1>
        <p className="text-sm text-text-muted mt-1">
          Manage all users across the platform.
        </p>
      </div>

      {/* Search */}
      <div className="relative mb-4">
        <Search
          size={16}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
        />
        <input
          type="search"
          placeholder="Search by name or email..."
          aria-label="Search users by name or email"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full max-w-sm pl-9 pr-3 py-2 rounded-md border border-border bg-surface text-sm text-text placeholder:text-text-muted outline-none focus:border-accent transition-colors"
        />
      </div>

      {/* Table */}
      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 border-b border-border">
              <th className="text-left px-4 py-3 font-medium text-text-muted">
                User
              </th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">
                Workspaces
              </th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">
                Tasks
              </th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">
                Status
              </th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">
                Admin
              </th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && users.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-text-muted">
                  Loading...
                </td>
              </tr>
            ) : users.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-text-muted">
                  No users found.
                </td>
              </tr>
            ) : (
              users.map((user) => (
                <tr
                  key={user.id}
                  className="border-b border-border last:border-b-0 hover:bg-surface-2/50 transition-colors"
                >
                  <td className="px-4 py-3">
                    <div className="font-medium text-text">
                      {user.name ?? "—"}
                    </div>
                    <div className="text-text-muted text-xs">{user.email}</div>
                  </td>
                  <td className="px-4 py-3 text-text-muted">
                    {user._count.memberships}
                  </td>
                  <td className="px-4 py-3 text-text-muted">
                    {user._count.createdTasks}
                  </td>
                  <td className="px-4 py-3">
                    {user.deletedAt ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-danger/15 text-danger">
                        Archived
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-success/15 text-success">
                        Active
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <button
                      onClick={() => handleToggleAdmin(user)}
                      disabled={togglingId === user.id}
                      aria-label={`${user.isSystemAdmin ? "Admin" : "User"}: ${user.name ?? user.email}`}
                      title={user.isSystemAdmin ? "Remove admin rights" : "Make admin"}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors disabled:opacity-50 ${
                        user.isSystemAdmin
                          ? "bg-accent/15 text-accent hover:bg-accent/25"
                          : "bg-surface-2 text-text-muted hover:bg-surface-2/80 hover:text-text"
                      }`}
                    >
                      {user.isSystemAdmin ? (
                        <>
                          <Shield size={13} />
                          Admin
                        </>
                      ) : (
                        <>
                          <ShieldOff size={13} />
                          User
                        </>
                      )}
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    {user.deletedAt ? (
                      <button
                        onClick={() => setUnarchivingUser(user)}
                        aria-label={`Un-archive ${user.name ?? user.email}`}
                        title="Restore this user's access"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-surface-2 text-text-muted hover:bg-surface-2/80 hover:text-text transition-colors"
                      >
                        <ArchiveRestore size={13} />
                        Un-archive
                      </button>
                    ) : (
                      <button
                        onClick={() => setArchivingUser(user)}
                        aria-label={`Archive ${user.name ?? user.email}`}
                        title="Archive this user"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-surface-2 text-text-muted hover:bg-surface-2/80 hover:text-text transition-colors"
                      >
                        <Archive size={13} />
                        Archive
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {meta.total > LIMIT && (
        <div className="flex items-center justify-between mt-4 text-sm text-text-muted">
          <span>
            Showing {meta.offset + 1}–{Math.min(meta.offset + LIMIT, meta.total)}{" "}
            of {meta.total}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => fetchUsers(meta.offset - LIMIT, debouncedSearch)}
              disabled={meta.offset === 0}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border bg-surface hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft size={14} />
              Prev
            </button>
            <span className="text-xs">
              Page {currentPage} of {totalPages}
            </span>
            <button
              onClick={() => fetchUsers(meta.offset + LIMIT, debouncedSearch)}
              disabled={meta.offset + LIMIT >= meta.total}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border bg-surface hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Next
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}

      {archivingUser && (
        <ArchiveUserDialog
          userId={archivingUser.id}
          userName={archivingUser.name ?? archivingUser.email}
          restoreFocusFallbackRef={usersHeadingRef}
          onClose={() => setArchivingUser(null)}
          onArchived={() => {
            void fetchUsers(meta.offset, debouncedSearch);
          }}
        />
      )}

      {unarchivingUser && (
        <UnarchiveUserDialog
          userId={unarchivingUser.id}
          userName={unarchivingUser.name ?? unarchivingUser.email}
          restoreFocusFallbackRef={usersHeadingRef}
          onClose={() => setUnarchivingUser(null)}
          onUnarchived={() => {
            // Deliberately does not close the dialog — same as the archive
            // flow (ArchiveUserDialog) — so the admin sees the restored
            // counts and the reassignment/MCP reminder at the moment it
            // matters, instead of the dialog vanishing the instant it
            // succeeds. The admin closes it themselves via "Close".
            void fetchUsers(meta.offset, debouncedSearch);
          }}
        />
      )}
    </div>
  );
}
