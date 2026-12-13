import { inject } from "@angular/core";
import { CanActivateFn, Router } from "@angular/router";
import { AgentAccessService } from "@core/services/agent-access.service";

export const agentAccessGuard: CanActivateFn = async () => {
  const agentAccessService = inject(AgentAccessService);
  const router = inject(Router);

  const allowed = await agentAccessService.checkAccess();
  return allowed || router.createUrlTree(["/"]);
};
