import '@angular/compiler';
import { Injector, runInInjectionContext } from '@angular/core';
import { expect, it, mock } from 'bun:test';
import { api } from '@convex/_generated/api';
import { AuthService } from '@core/services/auth.service';
import { ConvexService } from '@core/services/convex.service';
import { ToastService } from '@core/services/toast.service';
import { UserManagementComponent } from './user-management.component';

it('requires a league manager and fresh confirmation for the selected account', async () => {
  let role = 'steward';
  const mutation = mock(async () => undefined);
  const success = mock();
  const injector = Injector.create({ providers: [
    { provide: ConvexService, useValue: { api, mutation } },
    { provide: AuthService, useValue: {
      getUserId: () => 'manager', requireUserId: () => 'manager', hasRole: (value: string) => role === value,
    } },
    { provide: ToastService, useValue: { success, error: mock() } },
  ] });
  const page = runInInjectionContext(injector, () => new UserManagementComponent());
  page.openEditModal({ _id: 'one', name: 'First' });
  expect(page.canRevokeSessions()).toBeFalse();
  role = 'league_manager';
  expect(page.canRevokeSessions()).toBeTrue();
  page.confirmRevocation.set(true);
  page.openEditModal({ _id: 'two', name: 'Second' });
  await page.revokeSessions();
  expect(mutation).not.toHaveBeenCalled();
  page.confirmRevocation.set(true);
  await page.revokeSessions();
  expect(mutation).toHaveBeenCalledWith(api.users.revokeUserSessions, { currentUserId: 'manager', userId: 'two' });
  expect(page.confirmRevocation()).toBeFalse();
  expect(success).toHaveBeenCalledTimes(1);
  page.openEditModal({ _id: 'manager' });
  expect(page.canRevokeSessions()).toBeFalse();
});
