import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { AuthService, type SessionInfo } from '@core/services/auth.service';
import { ThemeService } from '@core/services/theme.service';
import { ColorModeService } from '@core/services/color-mode.service';
import { SidebarStateService } from '@core/services/sidebar-state.service';
import { LOCAL_TEST_MODE_HEADER_COMPONENT } from '@core/test-mode/test-mode.entry';
import { ToastService } from '@core/services/toast.service';

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [CommonModule, RouterLink],
  template: `
    <header class="fixed top-0 left-0 right-0 h-16 bg-white border-b border-gray-200 z-40 dark:bg-gray-900 dark:border-gray-700">
      <div class="flex items-center justify-between h-full px-4 lg:px-6">
        <!-- Logo and brand -->
        <div class="flex items-center gap-4">
          <button
            class="p-2 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800"
            (click)="toggleMenu()"
            [attr.aria-label]="sidebarStateService.isCollapsed() ? 'Expand sidebar' : 'Collapse sidebar'"
          >
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"></path>
            </svg>
          </button>
          <a routerLink="/" class="flex items-center gap-2">
            <div class="w-8 h-8 bg-primary-600 rounded-lg flex items-center justify-center">
              <svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path>
              </svg>
            </div>
            <span class="text-xl font-bold text-gray-900 hidden sm:block dark:text-gray-100">StewardSync</span>
          </a>
        </div>

        <!-- User menu -->
        <div class="flex items-center gap-4">
          @if (testModeHeaderComponent) {
            <ng-container *ngComponentOutlet="testModeHeaderComponent" />
          }
          <button
            class="p-2 rounded-lg text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition-colors dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800"
            (click)="colorModeService.toggleColorBlindMode()"
            [attr.aria-label]="colorModeService.isColorBlind() ? 'Disable accessible colors' : 'Enable accessible colors'"
            [title]="colorModeService.isColorBlind() ? 'Accessible colors on' : 'Accessible colors off'"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 21a4 4 0 01-4-4V5a2 2 0 012-2h4a2 2 0 012 2v12a4 4 0 01-4 4zm0 0h12a2 2 0 002-2v-4a2 2 0 00-2-2h-2.343M11 7.343l1.657-1.657a2 2 0 012.828 0l2.829 2.829a2 2 0 010 2.828l-8.486 8.485M7 17h.01"></path>
            </svg>
          </button>
          <button
            class="p-2 rounded-lg text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition-colors dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800"
            (click)="themeService.toggleTheme()"
            [attr.aria-label]="themeService.isDark() ? 'Switch to light mode' : 'Switch to dark mode'"
          >
            @if (themeService.isDark()) {
              <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M12 5a7 7 0 100 14 7 7 0 000-14z"></path>
              </svg>
            } @else {
              <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12.79A9 9 0 1111.21 3a7 7 0 109.79 9.79z"></path>
              </svg>
            }
          </button>
          @if (authService.user(); as user) {
            <div class="flex items-center gap-3">
              <div class="hidden md:block text-right">
                <p class="text-sm font-medium text-gray-900 dark:text-gray-100">{{ user.name }}</p>
                <p class="text-xs text-gray-500 capitalize dark:text-gray-400">{{ user.role?.displayName }}</p>
              </div>
              <div class="relative">
                <button
                  class="flex items-center gap-2 p-1 rounded-full hover:bg-gray-100 transition-colors dark:hover:bg-gray-800"
                  aria-label="Account menu"
                  [attr.aria-expanded]="showUserMenu"
                  (click)="toggleUserMenu()"
                >
                  @if (user.avatarUrl) {
                    <img
                      [src]="user.avatarUrl"
                      [alt]="user.name"
                      class="w-8 h-8 rounded-full"
                    />
                  } @else {
                    <div class="w-8 h-8 rounded-full bg-primary-100 flex items-center justify-center dark:bg-primary-900/40">
                      <span class="text-sm font-medium text-primary-700 dark:text-primary-200">
                        {{ user.name.charAt(0).toUpperCase() }}
                      </span>
                    </div>
                  }
                </button>

                @if (showUserMenu) {
                  <div class="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50 dark:bg-gray-800 dark:border-gray-700">
                    <div class="px-4 py-2 border-b border-gray-100 md:hidden dark:border-gray-700">
                      <p class="text-sm font-medium text-gray-900 dark:text-gray-100">{{ user.name }}</p>
                      <p class="text-xs text-gray-500 capitalize dark:text-gray-400">{{ user.role?.displayName }}</p>
                    </div>
                    <button
                      class="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                      (click)="logout()"
                    >
                      Sign out
                    </button>
                    <button
                      class="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                      [attr.aria-expanded]="showSessions()"
                      (click)="toggleSessions()"
                    >
                      {{ showSessions() ? 'Hide sessions' : 'Manage sessions' }}
                    </button>
                    @if (showSessions()) {
                      <div class="border-t border-gray-100 px-4 py-3 dark:border-gray-700">
                        @if (sessionsLoading()) {
                          <p class="text-xs text-gray-500 dark:text-gray-400">Loading sessions...</p>
                        } @else if (sessionsError()) {
                          <p class="text-xs text-red-600 dark:text-red-400">{{ sessionsError() }}</p>
                        } @else {
                          <p class="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Active sessions</p>
                          <div class="max-h-48 space-y-2 overflow-y-auto">
                            @for (session of sessions(); track session._id) {
                              <div class="rounded-md bg-gray-50 px-2 py-2 text-xs dark:bg-gray-900">
                                <div class="flex items-center justify-between gap-2">
                                  <span class="font-medium text-gray-800 dark:text-gray-100">
                                    {{ session.current ? 'This browser' : 'Other session' }}
                                  </span>
                                  @if (session.current) {
                                    <span class="text-green-600 dark:text-green-400">Current</span>
                                  } @else {
                                    <button
                                      type="button"
                                      class="text-red-600 hover:underline dark:text-red-400"
                                      [disabled]="revokingSession() === session._id"
                                      (click)="revokeSession(session)"
                                    >
                                      Revoke
                                    </button>
                                  }
                                </div>
                                <p class="mt-1 text-gray-500 dark:text-gray-400">
                                  Created {{ session.createdAt | date:'short' }} · Expires {{ session.expiresAt | date:'short' }}
                                </p>
                              </div>
                            } @empty {
                              <p class="text-xs text-gray-500 dark:text-gray-400">No active sessions found.</p>
                            }
                          </div>
                          <button
                            type="button"
                            class="mt-3 w-full rounded-md border border-red-200 px-2 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950"
                            [disabled]="sessionsLoading()"
                            (click)="revokeAllSessions()"
                          >
                            Sign out all sessions
                          </button>
                        }
                      </div>
                    }
                  </div>
                }
              </div>
            </div>
          }
        </div>
      </div>
    </header>
  `
})
export class HeaderComponent {
  authService = inject(AuthService);
  themeService = inject(ThemeService);
  colorModeService = inject(ColorModeService);
  private readonly toast = inject(ToastService);
  readonly sidebarStateService = inject(SidebarStateService);
  protected readonly testModeHeaderComponent = LOCAL_TEST_MODE_HEADER_COMPONENT;

  showUserMenu = false;
  readonly showSessions = signal(false);
  readonly sessions = signal<SessionInfo[]>([]);
  readonly sessionsLoading = signal(false);
  readonly sessionsError = signal("");
  readonly revokingSession = signal<string | null>(null);

  toggleUserMenu(): void {
    this.showUserMenu = !this.showUserMenu;
    if (!this.showUserMenu) this.showSessions.set(false);
  }

  toggleMenu(): void {
    // Check screen size
    const isMobile = window.innerWidth < 1024; // lg breakpoint

    if (isMobile) {
      this.sidebarStateService.toggleMobile();
    } else {
      this.sidebarStateService.toggleDesktop();
    }
  }

  async logout(): Promise<void> {
    this.showUserMenu = false;
    const confirmed = await this.authService.logout();
    if (!confirmed) {
      this.toast.error("Your session was cleared from this device, but the server could not confirm revocation. Sign in again after checking your connection.");
    }
  }

  async toggleSessions(): Promise<void> {
    const next = !this.showSessions();
    this.showSessions.set(next);
    if (!next) return;
    this.sessionsError.set("");
    this.sessionsLoading.set(true);
    try {
      this.sessions.set(await this.authService.listSessions());
    } catch {
      this.sessionsError.set("Unable to load active sessions. Please try again.");
    } finally {
      this.sessionsLoading.set(false);
    }
  }

  async revokeSession(session: SessionInfo): Promise<void> {
    this.revokingSession.set(session._id);
    const revoked = await this.authService.revokeOtherSession(session._id);
    this.revokingSession.set(null);
    if (!revoked) {
      this.toast.error("Unable to revoke that session. Please try again.");
      return;
    }
    this.sessions.update((sessions) => sessions.filter((item) => item._id !== session._id));
    this.toast.success("Session revoked.");
  }

  async revokeAllSessions(): Promise<void> {
    this.sessionsLoading.set(true);
    const revoked = await this.authService.revokeAllSessions();
    this.sessionsLoading.set(false);
    if (!revoked) {
      this.toast.error("Unable to revoke all sessions. Please try again.");
      return;
    }
    this.showUserMenu = false;
  }
}
