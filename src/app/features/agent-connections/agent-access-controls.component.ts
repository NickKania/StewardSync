import { CommonModule } from "@angular/common";
import { Component, computed, effect, inject, input, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import {
  AGENT_ROLES, DEFAULT_AGENT_ACCESS_ROLES, type AgentRole,
} from "@convex/lib/agentTokens";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import { BadgeComponent } from "@shared/components/badge/badge.component";
import { ButtonComponent } from "@shared/components/button/button.component";
import { CardComponent } from "@shared/components/card/card.component";
import { LoadingComponent } from "@shared/components/loading/loading.component";
import { DateFormatPipe } from "@shared/pipes/date-format.pipe";

type AccessPolicyData = FunctionReturnType<typeof api.agentTokens.getAccessPolicy>;
type ListedUser = FunctionReturnType<typeof api.users.list>[number];

@Component({
  selector: "app-agent-access-controls",
  standalone: true,
  host: { class: "block min-w-0" },
  imports: [
    CommonModule,
    FormsModule,
    BadgeComponent,
    ButtonComponent,
    CardComponent,
    LoadingComponent,
    DateFormatPipe,
  ],
  template: `
    <app-card
      title="Access Controls"
      subtitle="Choose which roles and specific users can open Agent Connections and create read-only MCP tokens."
    >
      @if (loading()) {
        <div class="py-8">
          <app-loading text="Loading access controls..." />
        </div>
      } @else if (loadError()) {
        <p role="alert" class="rounded-lg bg-amber-50 p-4 text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Unable to load access controls. Refresh or sign in again to continue.
        </p>
      } @else {
        <div class="space-y-6 py-2">
          <div>
            <h4 class="font-semibold text-gray-900 dark:text-gray-100">Allowed Roles</h4>
            <p class="mt-1 text-gray-600 dark:text-gray-400">
              Users with any selected role can access this tab and manage their own agent tokens.
              League Managers always keep access.
            </p>
            <div class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              @for (role of allRoles; track role) {
                <label
                  class="flex min-h-[4.25rem] cursor-pointer items-center gap-3 rounded-lg border border-gray-200 px-4 py-3 transition-colors hover:border-gray-300 dark:border-gray-700 dark:hover:border-gray-600"
                  [class.cursor-not-allowed]="role === 'league_manager'"
                  [class.bg-gray-50]="role === 'league_manager'"
                  [class.dark:bg-gray-800]="role === 'league_manager'"
                >
                  <input
                    type="checkbox"
                    class="shrink-0"
                    [disabled]="role === 'league_manager' || saving()"
                    [checked]="draftRoles().includes(role)"
                    (change)="toggleRole(role)"
                  />
                  <span class="min-w-0 flex-1">
                    <span class="block font-medium leading-snug text-gray-900 dark:text-gray-100">{{ roleLabel(role) }}</span>
                    @if (role === 'league_manager') {
                      <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">Always enabled</span>
                    }
                  </span>
                </label>
              }
            </div>
          </div>

          <div class="border-t border-gray-200 pt-6 dark:border-gray-700">
            <h4 class="font-semibold text-gray-900 dark:text-gray-100">Specific User Exceptions</h4>
            <p class="mt-1 text-gray-600 dark:text-gray-400">
              Grant individual users access even if their role is not enabled above.
              Each user's token role ceiling remains capped at their own role.
            </p>

            <div class="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <input
                type="search"
                class="input sm:max-w-xs"
                placeholder="Filter users by name or role..."
                [disabled]="saving()"
                [ngModel]="userSearch()"
                (ngModelChange)="userSearch.set($event)"
              />
              <select
                class="input flex-1"
                [disabled]="saving() || availableUsers().length === 0"
                [ngModel]="selectedUserId()"
                (ngModelChange)="selectedUserId.set($event)"
              >
                <option value="">
                  {{ availableUsers().length ? 'Select a user to grant access...' : 'No matching users available' }}
                </option>
                @for (user of availableUsers(); track user._id) {
                  <option [value]="user._id">
                    {{ formatUserOption(user) }}
                  </option>
                }
              </select>
              <app-button
                class="shrink-0"
                variant="secondary"
                [disabled]="saving() || !selectedUserId()"
                (onClick)="addSelectedUser()"
              >
                Add User
              </app-button>
            </div>

            @if (selectedUsers().length > 0) {
              <div class="mt-4 flex flex-wrap gap-2">
                @for (entry of selectedUsers(); track entry._id) {
                  <div
                    class="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 dark:border-gray-700 dark:bg-gray-800"
                  >
                    <span class="font-medium text-gray-900 dark:text-gray-100">{{ entry.name }}</span>
                    <app-badge size="sm" variant="default">{{ entry.roleDisplayName }}</app-badge>
                    <button
                      type="button"
                      class="ml-1 text-xs font-medium text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                      [disabled]="saving()"
                      (click)="removeUser(entry._id)"
                    >
                      Remove
                    </button>
                  </div>
                }
              </div>
            } @else {
              <p class="mt-3 text-xs text-gray-500 dark:text-gray-400">
                No individual user exceptions configured.
              </p>
            }
          </div>

          <div class="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-4 dark:border-gray-700">
            <p class="text-xs text-gray-500 dark:text-gray-400">
              @if (policy()?.updatedAt; as updatedAt) {
                Last updated {{ updatedAt | dateFormat }}
                @if (policy()?.updatedByName; as updatedByName) {
                  by {{ updatedByName }}
                }
              } @else {
                Using default policy (Head Steward, Event Manager, League Manager).
              }
            </p>
            <div class="flex items-center gap-2">
              @if (dirty()) {
                <app-button variant="ghost" size="sm" [disabled]="saving()" (onClick)="resetDraft()">
                  Reset
                </app-button>
              }
              <app-button [loading]="saving()" [disabled]="!dirty()" (onClick)="save()">
                Save Access Controls
              </app-button>
            </div>
          </div>
        </div>
      }
    </app-card>
  `,
})
export class AgentAccessControlsComponent {
  readonly sessionToken = input.required<string>();

  private readonly convex = inject(ConvexService);
  private readonly toast = inject(ToastService);

  readonly allRoles = AGENT_ROLES;
  readonly policy = signal<AccessPolicyData | null>(null);
  readonly users = signal<ListedUser[]>([]);
  private readonly policyQuery = signal<ReturnType<AgentAccessControlsComponent["subscribePolicy"]> | null>(null);
  readonly loading = computed(() => this.policyQuery()?.loading() ?? true);
  readonly loadError = computed(() => !!this.policyQuery()?.error());
  readonly saving = signal(false);

  readonly draftRoles = signal<AgentRole[]>([...DEFAULT_AGENT_ACCESS_ROLES]);
  readonly draftUserIds = signal<Id<"users">[]>([]);
  readonly userSearch = signal("");
  readonly selectedUserId = signal("");

  private readonly savedRolesKey = computed(() =>
    [...(this.policy()?.allowedRoles ?? DEFAULT_AGENT_ACCESS_ROLES)].sort().join(","),
  );
  private readonly draftRolesKey = computed(() => [...this.draftRoles()].sort().join(","));
  private readonly savedUsersKey = computed(() =>
    [...(this.policy()?.allowedUserIds ?? [])].sort().join(","),
  );
  private readonly draftUsersKey = computed(() => [...this.draftUserIds()].sort().join(","));

  readonly dirty = computed(
    () =>
      this.savedRolesKey() !== this.draftRolesKey() ||
      this.savedUsersKey() !== this.draftUsersKey(),
  );

  readonly selectedUsers = computed(() => {
    const usersById = new Map(this.users().map(user => [user._id, user]));
    const policyUsersById = new Map((this.policy()?.allowedUsers ?? []).map(user => [user._id, user]));
    return this.draftUserIds().map((id) => {
      const listed = usersById.get(id);
      if (listed) {
        return {
          _id: listed._id,
          name: listed.officialName ? `${listed.name} (${listed.officialName})` : listed.name,
          roleDisplayName: listed.role?.displayName ?? "Driver",
        };
      }
      const fromPolicy = policyUsersById.get(id);
      return {
        _id: id,
        name: fromPolicy?.name ?? "Unknown user",
        roleDisplayName: fromPolicy?.roleDisplayName ?? "Driver",
      };
    });
  });

  readonly availableUsers = computed(() => {
    const selected = new Set<string>(this.draftUserIds());
    const needle = this.userSearch().trim().toLowerCase();
    return this.users()
      .filter((user) => {
        if (selected.has(user._id)) return false;
        if (user.role?.name === "league_manager") return false;
        if (!needle) return true;
        const haystack = [
          user.name,
          user.officialName ?? "",
          user.discordUsername ?? "",
          user.role?.displayName ?? "",
          user.role?.name ?? "",
        ].join(" ").toLowerCase();
        return haystack.includes(needle);
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  constructor() {
    effect((onCleanup) => {
      const token = this.sessionToken();
      const policyQuery = this.subscribePolicy(token);
      this.policyQuery.set(policyQuery);

      const usersQuery = this.convex.createReactiveQuery(
        api.users.list,
        {},
        (data) => {
          this.users.set(data);
        },
      );

      onCleanup(() => {
        policyQuery.unsubscribe();
        usersQuery.unsubscribe();
      });
    }, { allowSignalWrites: true });
  }

  private subscribePolicy(sessionToken: string) {
    return this.convex.createReactiveQuery(
      api.agentTokens.getAccessPolicy,
      { sessionToken },
      (data) => {
        const wasDirty = this.dirty();
        const hadPolicy = this.policy() !== null;
        this.policy.set(data);
        if (!hadPolicy || !wasDirty) {
          this.draftRoles.set([...data.allowedRoles]);
          this.draftUserIds.set([...data.allowedUserIds]);
        }
      },
    );
  }

  roleLabel(role: string): string {
    return role.split("_").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  }

  formatUserOption(user: ListedUser): string {
    const roleLabel = user.role?.displayName ?? "Driver";
    const name = user.officialName && user.officialName !== user.name
      ? `${user.name} (${user.officialName})`
      : user.name;
    const roleCovered = user.role?.name && this.draftRoles().includes(user.role.name as AgentRole);
    return roleCovered ? `${name} — ${roleLabel} (already allowed by role)` : `${name} — ${roleLabel}`;
  }

  toggleRole(role: AgentRole): void {
    if (role === "league_manager") return;
    this.draftRoles.update((roles) => {
      const next = roles.includes(role)
        ? roles.filter(item => item !== role)
        : [...roles, role];
      return AGENT_ROLES.filter(candidate => candidate === "league_manager" || next.includes(candidate));
    });
  }

  addSelectedUser(): void {
    const id = this.selectedUserId() as Id<"users">;
    if (!id) return;
    this.draftUserIds.update(ids => ids.includes(id) ? ids : [...ids, id]);
    this.selectedUserId.set("");
  }

  removeUser(id: Id<"users">): void {
    this.draftUserIds.update(ids => ids.filter(item => item !== id));
  }

  resetDraft(): void {
    const current = this.policy();
    this.draftRoles.set([...(current?.allowedRoles ?? DEFAULT_AGENT_ACCESS_ROLES)]);
    this.draftUserIds.set([...(current?.allowedUserIds ?? [])]);
    this.selectedUserId.set("");
  }

  async save(): Promise<void> {
    if (this.saving() || !this.dirty()) return;
    this.saving.set(true);
    try {
      const saved = await this.convex.action(api.agentTokens.updateAccessPolicy, {
        sessionToken: this.sessionToken(),
        allowedRoles: this.draftRoles(),
        allowedUserIds: this.draftUserIds(),
      });
      this.draftRoles.set([...saved.allowedRoles]);
      this.draftUserIds.set([...saved.allowedUserIds]);
      this.toast.success("Agent Connections access controls updated.");
    } catch {
      this.toast.error("Could not update access controls. Check your session and try again.");
    } finally {
      this.saving.set(false);
    }
  }
}
