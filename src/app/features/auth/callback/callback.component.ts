import { Component, inject, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { AuthService } from '@core/services/auth.service';
import { REDIRECT_PREFIX } from '@core/services/discord-login';
import { ToastService } from '@core/services/toast.service';

const DISCORD_AUTH_SUCCESS = 'discord-auth-success';
const DISCORD_AUTH_ERROR = 'discord-auth-error';

@Component({
  selector: 'app-callback',
  standalone: true,
  template: `
    <div class="min-h-screen flex items-center justify-center bg-gradient-to-br from-primary-900 via-primary-800 to-gray-900">
      <div class="bg-white rounded-2xl shadow-2xl p-8 text-center dark:bg-gray-900">
        <div class="animate-spin rounded-full h-12 w-12 border-b-2 border-primary-600 mx-auto mb-4"></div>
        <h2 class="text-xl font-semibold text-gray-900 dark:text-gray-100">Completing sign in...</h2>
      </div>
    </div>
  `
})
export class CallbackComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);

  async ngOnInit(): Promise<void> {
    // The authenticated layout can remount this outlet while navigating home.
    if (this.auth.isAuthenticated()) return;
    const params = this.route.snapshot.queryParamMap;
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');
    window.history.replaceState(window.history.state, '', window.location.pathname);

    // A tab opened from another site can still have an opener after a full-page redirect.
    if (state?.startsWith(REDIRECT_PREFIX) || !window.opener) {
      try {
        await this.auth.completeDiscordRedirect(error ? undefined : code ?? undefined, state ?? undefined);
      } catch (failure) {
        this.toast.error(failure instanceof Error ? failure.message : 'Failed to sign in with Discord');
        await this.router.navigateByUrl('/login', { replaceUrl: true });
      }
      return;
    }

    const message = error || !code
      ? { type: DISCORD_AUTH_ERROR, error: params.get('error_description') || error || 'No authorization code received' }
      : { type: DISCORD_AUTH_SUCCESS, code, state };
    window.opener.postMessage(message, window.location.origin);
    window.close();
  }
}
