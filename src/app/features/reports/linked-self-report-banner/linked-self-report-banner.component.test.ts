import "@angular/compiler";
import {
  createEnvironmentInjector, Injector, runInInjectionContext, signal, ɵEffectScheduler, ɵINJECTOR_SCOPE,
  type EnvironmentInjector,
} from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { afterEach, describe, expect, it, mock } from "bun:test";

import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import type { Id } from "@convex/_generated/dataModel";
import type { LinkedSelfReportEvidence } from "@convex/selfReportLinking";
import { LinkedSelfReportBannerComponent } from "./linked-self-report-banner.component";

const REPORT = { _id: "report" as Id<"reports">, updatedAt: 123 };
const EVIDENCE: LinkedSelfReportEvidence = {
  _id: REPORT._id, isFinalized: false, selfReportMessageId: "123",
  selfReportMessageUrl: "https://discord.com/channels/1/2/123", selfReportSnippet: "Fixture evidence",
};

describe("LinkedSelfReportBannerComponent", () => {
  let injector: EnvironmentInjector;

  function createBanner(initialRole = "steward") {
    const role = signal(initialRole);
    const action = mock(async () => EVIDENCE);
    const success = mock();
    injector = createEnvironmentInjector([
      { provide: ɵINJECTOR_SCOPE, useValue: "root" },
      { provide: AuthService, useValue: {
        hasRole: (...roles: string[]) => roles.includes(role()),
        requireDiscordAccessToken: () => "fixture-token",
      } },
      { provide: ToastService, useValue: { success, error: mock() } },
      {
        provide: ConvexService,
        useValue: {
          api: { selfReportLinking: { getLinkedEvidenceForReport: "get-evidence", unlinkSelfReport: "unlink" } },
          action,
        },
      },
    ], Injector.NULL as EnvironmentInjector);
    const component = runInInjectionContext(injector, () => new LinkedSelfReportBannerComponent());
    const reportInput = component.report[SIGNAL];
    reportInput.applyValueToInputSignal(reportInput, REPORT);
    const flush = () => injector.get(ɵEffectScheduler).flush();
    return { component, action, success, role, flush };
  }

  afterEach(() => injector.destroy());

  it("loads evidence for staff and clears it when switching to Driver", async () => {
    const { component, action, role, flush } = createBanner("driver");
    flush();
    expect(component.canViewEvidence()).toBe(false);
    expect(component.evidence()).toBeNull();
    expect(action).not.toHaveBeenCalled();

    role.set("steward");
    flush();
    await Bun.sleep(0);
    expect(action).toHaveBeenCalledWith("get-evidence", { reportId: REPORT._id, discordAccessToken: "fixture-token" });
    expect(component.evidence()).toEqual(EVIDENCE);

    role.set("driver");
    flush();
    expect(component.canViewEvidence()).toBe(false);
    expect(component.evidence()).toBeNull();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("ignores pending evidence after switching to Driver", async () => {
    const { component, action, role, flush } = createBanner();
    let resolveEvidence!: (evidence: LinkedSelfReportEvidence) => void;
    const pending = new Promise<LinkedSelfReportEvidence>((resolve) => { resolveEvidence = resolve; });
    action.mockReturnValueOnce(pending);
    flush();
    expect(action).toHaveBeenCalledTimes(1);

    role.set("driver");
    flush();
    resolveEvidence(EVIDENCE);
    await Bun.sleep(0);
    expect(component.evidence()).toBeNull();
  });

  it.each([
    ["https://discord.com/channels/1/2/123", true],
    ["https://ptb.discord.com/channels/@me/2/123", true],
    ["https://canary.discordapp.com/channels/1/2/123?source=test", true],
    ["http://discord.com/channels/1/2/123", false],
    ["https://discord.com.example/channels/1/2/123", false],
    ["https://discord.com@example.com/channels/1/2/123", false],
    ["https://discord.com/invite/123", false],
    ["javascript:void(0)", false],
  ])("checks whether %s is a Discord message URL", (url, allowed) => {
    const { component } = createBanner();
    component.evidence.set({ ...EVIDENCE, selfReportMessageUrl: url });
    expect(component.messageUrl()).toBe(allowed ? url : null);
  });

  it("clears evidence after a successful unlink", async () => {
    const { component, action, success } = createBanner();
    component.evidence.set(EVIDENCE);
    await component.unlink(EVIDENCE);
    expect(action).toHaveBeenCalledWith("unlink", { reportId: REPORT._id, discordAccessToken: "fixture-token" });
    expect(component.evidence()).toBeNull();
    expect(component.unlinking()).toBe(false);
    expect(success).toHaveBeenCalledWith("Self-report unlinked");
  });
});
