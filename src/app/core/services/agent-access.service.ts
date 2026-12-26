import { computed, effect, inject, Injectable, signal } from "@angular/core";
import { AuthService } from "./auth.service";
import { ConvexService } from "./convex.service";

@Injectable({
  providedIn: "root",
})
export class AgentAccessService {
  private readonly authService = inject(AuthService);
  private readonly convex = inject(ConvexService);

  private readonly remoteCanAccess = signal<boolean | null>(null);

  readonly canConfigure = computed(() => this.authService.userRole() === "league_manager");
  readonly canAccess = computed(() => {
    if (this.canConfigure()) return true;
    return this.remoteCanAccess() === true;
  });

  constructor() {
    effect(
      (onCleanup) => {
        const userId = this.authService.getUserId();
        this.authService.sessionVersion();
        this.remoteCanAccess.set(null);
        if (!userId) return;

        const query = this.convex.createReactiveQuery(
          this.convex.api.agentTokens.getMyAccess,
          {},
          (access) => {
            this.remoteCanAccess.set(access.canAccess);
          },
        );
        onCleanup(() => query.unsubscribe());
      },
      { allowSignalWrites: true },
    );
  }

  async checkAccess(): Promise<boolean> {
    await this.authService.whenInitialized();
    const userId = this.authService.getUserId();
    if (!userId) return false;
    if (this.authService.userRole() === "league_manager") return true;

    try {
      const access = await this.convex.query(
        this.convex.api.agentTokens.getMyAccess,
        {},
      );
      if (this.authService.getUserId() !== userId) return false;
      this.remoteCanAccess.set(access.canAccess);
      return access.canAccess;
    } catch {
      return false;
    }
  }
}
