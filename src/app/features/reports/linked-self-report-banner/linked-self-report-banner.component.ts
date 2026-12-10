import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from "@angular/core";
import { PercentPipe } from "@angular/common";
import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import { BadgeComponent } from "@shared/components/badge/badge.component";
import { ButtonComponent } from "@shared/components/button/button.component";
import { DateFormatPipe } from "@shared/pipes/date-format.pipe";
import { getDiscordMessageId } from "@convex/lib/discordMessage";
import type { LinkedSelfReportEvidence } from "@convex/selfReportLinking";
import type { Doc } from "@convex/_generated/dataModel";

type ReportReference = Pick<Doc<"reports">, "_id" | "updatedAt">;
const STAFF_ROLES = ["steward", "head_steward", "event_manager", "league_manager"] as const;

@Component({
  selector: "app-linked-self-report-banner",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "block min-w-0 empty:hidden" },
  imports: [PercentPipe, DateFormatPipe, BadgeComponent, ButtonComponent],
  template: `
    @if (canViewEvidence() && evidence(); as linked) {
      <section aria-label="Linked self-report"
               class="space-y-2 rounded-lg border border-primary-200 border-l-4 bg-primary-50 dark:border-primary-800 dark:bg-primary-900/20"
               [class.mt-2]="inline()"
               [class.p-3]="inline()"
               [class.p-4]="!inline()">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <app-badge variant="primary">Linked self-report</app-badge>
            @if (messageUrl(); as url) {
              <a [href]="url" target="_blank" rel="noopener noreferrer"
                 class="text-sm font-medium text-primary-800 underline underline-offset-2 dark:text-primary-200">
                Open Discord message
              </a>
            }
            @if (linked.selfReportMatchConfidence !== undefined) {
              <app-badge variant="success" size="sm">{{ linked.selfReportMatchConfidence | percent }} confidence</app-badge>
            }
          </div>
          @if (!linked.isFinalized) {
            <app-button type="button" size="sm" variant="secondary" [loading]="unlinking()" (onClick)="unlink(linked)">
              Unlink
            </app-button>
          }
        </div>
        @if (linked.selfReportMatchReason) {
          <p class="text-sm text-gray-700 dark:text-gray-300">{{ linked.selfReportMatchReason }}</p>
        }
        @if (linked.selfReportSnippet) {
          <blockquote class="whitespace-pre-wrap break-words text-sm text-gray-700 dark:text-gray-300">{{ linked.selfReportSnippet }}</blockquote>
        }
        @if (linked.selfReportParsedAt !== undefined) {
          <p class="text-xs text-gray-600 dark:text-gray-400">Parsed {{ linked.selfReportParsedAt | dateFormat: "PPp" }}</p>
        }
      </section>
    }
  `,
})
export class LinkedSelfReportBannerComponent {
  private readonly auth = inject(AuthService);
  private readonly convex = inject(ConvexService);
  private readonly toast = inject(ToastService);

  readonly report = input.required<ReportReference | null>();
  readonly inline = input(false);
  readonly canViewEvidence = computed(() => this.auth.hasRole(...STAFF_ROLES));
  readonly evidence = signal<LinkedSelfReportEvidence | null>(null);
  readonly messageUrl = computed(() => {
    const url = this.evidence()?.selfReportMessageUrl;
    return url && getDiscordMessageId(url) ? url : null;
  });
  private readonly reportId = computed(() => this.report()?._id);
  private readonly reportUpdatedAt = computed(() => this.report()?.updatedAt);
  readonly unlinking = signal(false);

  constructor() {
    effect((onCleanup) => {
      const canView = this.canViewEvidence();
      const reportId = this.reportId();
      this.reportUpdatedAt();
      this.evidence.set(null);
      if (!canView || !reportId) return;

      let current = true;
      onCleanup(() => { current = false; });
      void this.loadEvidence(reportId).then((evidence) => {
        if (current) this.evidence.set(evidence);
      }).catch((error: unknown) => {
        if (current) console.warn("Unable to load linked self-report evidence", error);
      });
    }, { allowSignalWrites: true });
  }

  private async loadEvidence(reportId: Doc<"reports">["_id"]) {
    return this.convex.action(this.convex.api.selfReportLinking.getLinkedEvidenceForReport, {
      reportId,
      discordAccessToken: this.auth.requireDiscordAccessToken(),
    });
  }

  async unlink(report: LinkedSelfReportEvidence): Promise<void> {
    this.unlinking.set(true);
    try {
      await this.convex.action(this.convex.api.selfReportLinking.unlinkSelfReport, {
        reportId: report._id,
        discordAccessToken: this.auth.requireDiscordAccessToken(),
      });
      if (this.evidence()?._id === report._id) this.evidence.set(null);
      this.toast.success("Self-report unlinked");
    } catch (error) {
      console.error("Unable to unlink the self-report", error);
      this.toast.error(error instanceof Error ? error.message : "Unable to unlink the self-report");
    } finally {
      this.unlinking.set(false);
    }
  }
}
