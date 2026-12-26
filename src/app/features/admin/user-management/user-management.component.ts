import { Component, inject, OnInit, OnDestroy, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { FunctionReturnType } from "convex/server";
import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { ConvexService } from '@core/services/convex.service';
import { ToastService } from '@core/services/toast.service';
import { AuthService } from '@core/services/auth.service';
import { CardComponent } from '@shared/components/card/card.component';
import { ButtonComponent } from '@shared/components/button/button.component';
import { BadgeComponent } from '@shared/components/badge/badge.component';
import { LoadingComponent } from '@shared/components/loading/loading.component';
import { ModalComponent } from '@shared/components/modal/modal.component';
import { DateFormatPipe } from '@shared/pipes/date-format.pipe';

type ManagedUser = FunctionReturnType<typeof api.users.list>[number];

@Component({
  selector: 'app-user-management',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    CardComponent,
    ButtonComponent,
    BadgeComponent,
    LoadingComponent,
    ModalComponent,
    DateFormatPipe
  ],
  template: `
    <div class="space-y-6">
      <!-- Header -->
      <div>
        <h1 class="text-2xl font-bold text-gray-900 dark:text-gray-100">User Management</h1>
        <p class="text-gray-500 mt-1 dark:text-gray-400">Manage user roles and permissions</p>
      </div>

      <!-- Users table -->
      <app-card title="All Users" [noPadding]="true">
        @if (loading()) {
          <div class="py-12">
            <app-loading text="Loading users..." />
          </div>
        } @else if (users().length > 0) {
          <!-- Desktop table -->
          <div class="hidden md:block overflow-x-auto">
            <table class="w-full">
              <thead class="bg-gray-50 dark:bg-gray-800">
                <tr class="text-left text-sm text-gray-500 dark:text-gray-400">
                  <th class="px-6 py-3 font-medium">User</th>
                  <th class="px-6 py-3 font-medium">Role</th>
                  <th class="px-6 py-3 font-medium">Joined</th>
                  <th class="px-6 py-3 font-medium"></th>
                </tr>
              </thead>
              <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
                @for (user of users(); track user._id) {
                  <tr class="hover:bg-gray-50 dark:hover:bg-gray-800">
                    <td class="px-6 py-4">
                      <div class="flex items-center gap-3">
                        @if (user.avatarUrl) {
                          <img
                            [src]="user.avatarUrl"
                            [alt]="user.name"
                            class="w-8 h-8 rounded-full"
                          />
                        } @else {
                          <div class="w-8 h-8 rounded-full bg-primary-100 flex items-center justify-center">
                            <span class="text-sm font-medium text-primary-700">
                              {{ user.name.charAt(0).toUpperCase() }}
                            </span>
                          </div>
                        }
                        <span class="font-medium text-gray-900 dark:text-gray-100">{{ user.name }}</span>
                      </div>
                    </td>
                    <td class="px-6 py-4">
                      <app-badge [variant]="getRoleVariant(user.role?.name)">
                        {{ user.role?.displayName }}
                      </app-badge>
                    </td>
                    <td class="px-6 py-4 text-gray-500 text-sm dark:text-gray-400">
                      {{ user.createdAt | dateFormat:'PP' }}
                    </td>
                    <td class="px-6 py-4">
                      <app-button
                        variant="ghost"
                        size="sm"
                        (onClick)="openEditModal(user)"
                      >
                        Edit User
                      </app-button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>

          <!-- Mobile card view -->
          <div class="md:hidden divide-y divide-gray-100 dark:divide-gray-800">
            @for (user of users(); track user._id) {
              <div class="p-4 hover:bg-gray-50 dark:hover:bg-gray-800">
                <div class="flex items-center justify-between gap-3">
                  <div class="flex items-center gap-3 min-w-0 flex-1">
                    @if (user.avatarUrl) {
                      <img
                        [src]="user.avatarUrl"
                        [alt]="user.name"
                        class="w-10 h-10 rounded-full shrink-0"
                      />
                    } @else {
                      <div class="w-10 h-10 rounded-full bg-primary-100 flex items-center justify-center shrink-0">
                        <span class="font-medium text-primary-700">
                          {{ user.name.charAt(0).toUpperCase() }}
                        </span>
                      </div>
                    }
                    <div class="min-w-0 flex-1">
                      <p class="font-medium text-gray-900 dark:text-gray-100 truncate">{{ user.name }}</p>
                      <div class="flex items-center gap-2 mt-1">
                        <app-badge [variant]="getRoleVariant(user.role?.name)" size="sm">
                          {{ user.role?.displayName }}
                        </app-badge>
                        <span class="text-xs text-gray-500 dark:text-gray-400">
                          Joined {{ user.createdAt | dateFormat:'PP' }}
                        </span>
                      </div>
                    </div>
                  </div>
                  <app-button
                    variant="ghost"
                    size="sm"
                    (onClick)="openEditModal(user)"
                  >
                    Edit
                  </app-button>
                </div>
              </div>
            }
          </div>
        } @else {
          <div class="text-center py-12">
            <p class="text-gray-500 dark:text-gray-400">No users found</p>
          </div>
        }
      </app-card>
    </div>

    <!-- Edit user modal -->
    <app-modal
      [isOpen]="showEditModal"
      title="Edit User"
      size="md"
      [fullscreenOnMobile]="true"
      (close)="closeEditModal()"
    >
      @if (selectedUser) {
        <div class="space-y-4">
          <div class="flex items-center gap-3 p-3 bg-gray-50 rounded-lg dark:bg-gray-800">
            @if (selectedUser.avatarUrl) {
              <img
                [src]="selectedUser.avatarUrl"
                [alt]="selectedUser.name"
                class="w-10 h-10 rounded-full"
              />
            } @else {
              <div class="w-10 h-10 rounded-full bg-primary-100 flex items-center justify-center">
                <span class="font-medium text-primary-700">
                  {{ selectedUser.name.charAt(0).toUpperCase() }}
                </span>
              </div>
            }
            <div>
              <p class="font-medium text-gray-900 dark:text-gray-100">{{ selectedUser.name }}</p>
            </div>
          </div>

          <div>
            <label class="label">New Role</label>
            <select class="input" [(ngModel)]="selectedRoleId">
              @for (role of roles(); track role._id) {
                <option [value]="role._id">{{ role.displayName }}</option>
              }
            </select>
          </div>

          <div>
            <label class="label">Official Name</label>
            <input
              type="text"
              class="input"
              placeholder="Enter official name"
              [(ngModel)]="selectedOfficialName"
            />
          </div>
          @if (canRevokeSessions()) {
            <section class="border-t border-gray-200 pt-4 dark:border-gray-700">
              <h3 class="font-medium text-gray-900 dark:text-gray-100">Account security</h3>
              @if (confirmRevocation()) {
                <p class="my-2 text-sm text-gray-600 dark:text-gray-300" role="alert">
                  Sign {{ selectedUser.name }} out of StewardSync on every device?
                  They can sign in again through Discord. Agent tokens remain active.
                </p>
                <div class="flex flex-wrap gap-2">
                  <app-button variant="danger" size="sm" [loading]="revoking()" (onClick)="revokeSessions()">Confirm sign out</app-button>
                  <app-button variant="secondary" size="sm" [disabled]="revoking()" (onClick)="confirmRevocation.set(false)">Keep signed in</app-button>
                </div>
              } @else {
                <app-button variant="danger" size="sm" [disabled]="saving()" (onClick)="confirmRevocation.set(true)">Sign out all devices</app-button>
              }
            </section>
          }
        </div>
      }

      @if (selectedUser) {
        <div modal-footer class="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end gap-3 dark:bg-gray-800 dark:border-gray-700">
          <app-button variant="secondary" (onClick)="closeEditModal()">
            Cancel
          </app-button>
          <app-button
            variant="primary"
            [loading]="saving()"
            [disabled]="revoking() || confirmRevocation()"
            (onClick)="saveChanges()"
          >
            Save Changes
          </app-button>
        </div>
      }
    </app-modal>
  `
})
export class UserManagementComponent implements OnInit, OnDestroy {
  private convex = inject(ConvexService);
  private toast = inject(ToastService);
  private authService = inject(AuthService);

  users = signal<ManagedUser[]>([]);
  roles = signal<FunctionReturnType<typeof api.users.listRoles>>([]);
  loading = signal(true);
  saving = signal(false);
  readonly revoking = signal(false);
  readonly confirmRevocation = signal(false);

  canRevokeSessions(): boolean {
    return this.authService.hasRole('league_manager') && !!this.selectedUser &&
      this.selectedUser._id !== this.authService.getUserId();
  }

  async revokeSessions(): Promise<void> {
    if (!this.selectedUser || !this.canRevokeSessions() || !this.confirmRevocation() || this.revoking() || this.saving()) return;
    const user = this.selectedUser;
    this.revoking.set(true);
    try {
      await this.convex.mutation(this.convex.api.users.revokeUserSessions, {
        currentUserId: this.authService.requireUserId(), userId: user._id,
      });
      this.toast.success(`Signed ${user.name} out of all StewardSync sessions.`);
      this.confirmRevocation.set(false);
    } catch {
      this.toast.error('Could not revoke sessions. Please try again.');
    } finally {
      this.revoking.set(false);
    }
  }

  showEditModal = false;
  selectedUser: ManagedUser | null = null;
  selectedRoleId: Id<'roles'> | '' = '';
  selectedOfficialName = '';

  private unsubscribes: (() => void)[] = [];

  ngOnInit(): void {
    this.loadData();
  }

  ngOnDestroy(): void {
    this.unsubscribes.forEach(unsub => unsub());
  }

  private loadData(): void {
    const usersQuery = this.convex.createReactiveQuery(
      this.convex.api.users.list,
      {},
      (data) => {
        this.users.set(data);
        this.loading.set(false);
      }
    );
    this.unsubscribes.push(usersQuery.unsubscribe);

    const rolesQuery = this.convex.createReactiveQuery(
      this.convex.api.users.listRoles,
      {},
      (data) => {
        this.roles.set(data);
      }
    );
    this.unsubscribes.push(rolesQuery.unsubscribe);
  }

  getRoleVariant(roleName: string | undefined): 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info' {
    switch (roleName) {
      case 'league_manager': return 'success';
      case 'event_manager': return 'primary';
      case 'head_steward': return 'info';
      case 'steward': return 'warning';
      default: return 'default';
    }
  }

  openEditModal(user: ManagedUser): void {
    this.confirmRevocation.set(false);
    this.selectedUser = user;
    this.selectedRoleId = user.roleId;
    this.selectedOfficialName = user.officialName ?? '';
    this.showEditModal = true;
  }

  closeEditModal(): void {
    this.showEditModal = false;
    this.selectedUser = null;
    this.selectedRoleId = '';
    this.selectedOfficialName = '';
  }

  async saveChanges(): Promise<void> {
    if (!this.selectedUser || !this.selectedRoleId || this.revoking()) return;

    const currentUserId = this.authService.getUserId();
    if (!currentUserId) {
      this.toast.error('Not authenticated');
      return;
    }

    this.saving.set(true);

    try {
      const roleChanged = this.selectedRoleId !== this.selectedUser.roleId;
      const originalOfficialName = (this.selectedUser.officialName ?? '').trim();
      const nextOfficialName = this.selectedOfficialName.trim();
      const officialNameChanged = nextOfficialName !== originalOfficialName;

      if (!roleChanged && !officialNameChanged) {
        this.toast.info('No changes to save');
        this.closeEditModal();
        return;
      }

      if (roleChanged) {
        await this.convex.mutation(
          this.convex.api.users.updateRole,
          {
            userId: this.selectedUser._id,
            roleId: this.selectedRoleId,
            currentUserId: currentUserId
          }
        );
      }

      if (officialNameChanged) {
        await this.convex.mutation(
          this.convex.api.users.updateOfficialName,
          {
            userId: this.selectedUser._id,
            officialName: this.selectedOfficialName,
            currentUserId: currentUserId
          }
        );
      }

      this.toast.success('User updated successfully');
      this.closeEditModal();
    } catch (error) {
      const errorMessage = this.extractUserFacingError(error instanceof Error ? error.message : "");
      this.toast.error(errorMessage || 'Failed to update user');
    } finally {
      this.saving.set(false);
    }
  }

  private extractUserFacingError(errorMessage: string): string {
    if (!errorMessage) return "";
    if (!errorMessage.includes("[CONVEX ")) return errorMessage;

    // Try to extract UserFacingError message
    const userFacingMatch = errorMessage.match(/Uncaught UserFacingError:\s*(.+?)(?:\s+at\s+|$)/s);
    if (userFacingMatch) {
      return userFacingMatch[1].trim();
    }

    // Try to extract regular Error message as fallback
    const errorMatch = errorMessage.match(/Error:\s*(.+?)(?:\s+at\s+|$)/s);
    if (errorMatch) {
      return errorMatch[1].trim();
    }

    // If no pattern matches, return original message
    return errorMessage;
  }
}
