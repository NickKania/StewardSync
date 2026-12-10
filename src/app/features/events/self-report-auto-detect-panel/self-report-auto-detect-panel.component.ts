import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from "@angular/core";
import { DatePipe, PercentPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import { IS_LOCAL_TEST_MODE } from "@core/test-mode/test-mode.entry";
import { BadgeComponent } from "@shared/components/badge/badge.component";
import { ButtonComponent } from "@shared/components/button/button.component";
import { CardComponent } from "@shared/components/card/card.component";
import { getDiscordMessageId, getDiscordMessageTimestamp, isDiscordAuthorId } from "@convex/lib/discordMessage";
import type { Id } from "@convex/_generated/dataModel";
import type { LinkingResult, SelfReportLinkCandidate } from "@convex/lib/selfReportAnalysis";
import type { DiscordMessage } from "@convex/selfReportDiscord";

const AUTO_LINK_CONFIDENCE = 0.8;

@Component({
  selector: "app-self-report-auto-detect-panel",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, DatePipe, PercentPipe, BadgeComponent, ButtonComponent, CardComponent],
  templateUrl: "./self-report-auto-detect-panel.component.html",
})
export class SelfReportAutoDetectPanelComponent {
  private readonly auth = inject(AuthService);
  private readonly convex = inject(ConvexService);
  private readonly toast = inject(ToastService);

  readonly eventId = input.required<Id<"events">>();
  readonly eventDate = input.required<number>();
  readonly localTestMode = signal(false);
  readonly mode = signal<"discord" | "paste">(IS_LOCAL_TEST_MODE ? "paste" : "discord");
  readonly pastedText = signal("");
  readonly authorId = signal("");
  readonly messageUrl = signal("");
  readonly busy = signal<"scan" | "link" | null>(null);
  readonly error = signal("");
  readonly result = signal<LinkingResult | null>(null);
  readonly matchedCount = computed(() =>
    new Set((this.result()?.candidates ?? []).flatMap((candidate) => (candidate.ticket ? [candidate.ticket.reportId] : []))).size,
  );
  readonly linkedCount = computed(() => this.result()?.candidates.filter((candidate) => candidate.linked).length ?? 0);
  readonly autoLinkCandidates = computed(() => {
    const result = this.result();
    return result && !result.truncated ? result.candidates.filter((candidate) =>
      !candidate.linked && candidate.ticket && candidate.match?.autoLinkEligible &&
      candidate.match.confidence >= AUTO_LINK_CONFIDENCE,
    ) : [];
  });

  constructor() {
    if (IS_LOCAL_TEST_MODE) {
      void this.convex.query(this.convex.api.testMode.getStatus, {}).then(({ enabled }) => {
        this.localTestMode.set(enabled);
        if (enabled) this.mode.set("paste");
      }).catch((error: unknown) => console.warn("Unable to check Local Test Mode status", error));
    }
  }

  changeMode(mode: "discord" | "paste"): void {
    this.mode.set(mode);
    this.error.set("");
    this.result.set(null);
  }

  hasSafeDiscordUrl(url: string | undefined): boolean {
    return !!url && !!getDiscordMessageId(url);
  }

  async scan(): Promise<void> {
    this.busy.set("scan");
    this.error.set("");
    this.result.set(null);
    try {
      const args = { eventId: this.eventId(), discordAccessToken: this.auth.requireDiscordAccessToken() };
      const api = this.convex.api.selfReportLinking;
      const result = this.mode() === "discord"
        ? await this.convex.action(api.processSelfReportsForEvent, args)
        : await this.convex.action(api.analyzeSelfReportMessages, { ...args, messages: [await this.getPastedMessage()] });
      this.result.set(result);
    } catch (error) {
      this.showError(error, "Unable to analyze self-reports");
    } finally {
      this.busy.set(null);
    }
  }

  async link(candidates: SelfReportLinkCandidate[]): Promise<void> {
    this.busy.set("link");
    this.error.set("");
    let linked = 0;
    const failures: string[] = [];
    try {
      const discordAccessToken = this.auth.requireDiscordAccessToken();
      for (const candidate of candidates) {
        if (!candidate.ticket || !candidate.match || candidate.linked) continue;
        try {
          await this.convex.action(this.convex.api.selfReportLinking.linkSelfReportToReport, {
            discordAccessToken,
            reportId: candidate.ticket.reportId,
            expectedReportedDriverId: candidate.ticket.expectedReportedDriverId,
            expectedEventId: candidate.ticket.expectedEventId,
            expectedRaceId: candidate.ticket.expectedRaceId,
            messageId: candidate.messageId,
            messageUrl: candidate.messageUrl,
            candidateId: candidate.candidateId,
            confidence: candidate.match.confidence,
            reason: candidate.match.matchReason,
            snippet: candidate.parsed.description,
          });
          this.updateLinked(candidate.candidateId, true);
          linked++;
        } catch (error) {
          const number = candidate.ticket.ticketNumber;
          failures.push(`${number === null ? "Ticket" : `Ticket #${number}`}: ${this.getError(error, "Link failed")}`);
        }
      }
      if (linked) this.toast.success(`Linked ${linked} self-report${linked === 1 ? "" : "s"}`);
      if (failures.length) this.error.set(failures.join("\n"));
    } catch (error) {
      this.showError(error, "Unable to link self-reports");
    } finally {
      this.busy.set(null);
    }
  }

  async unlink(candidate: SelfReportLinkCandidate): Promise<void> {
    if (!candidate.ticket) return;
    this.busy.set("link");
    this.error.set("");
    try {
      await this.convex.action(this.convex.api.selfReportLinking.unlinkSelfReport, {
        discordAccessToken: this.auth.requireDiscordAccessToken(),
        reportId: candidate.ticket.reportId,
      });
      this.updateLinked(candidate.candidateId, false);
      this.toast.success("Self-report unlinked");
    } catch (error) {
      this.showError(error, "Unable to unlink the self-report");
    } finally {
      this.busy.set(null);
    }
  }

  private async getPastedMessage(): Promise<DiscordMessage> {
    const content = this.pastedText().trim();
    const url = this.messageUrl().trim();
    const authorId = this.authorId().trim();
    let id = getDiscordMessageId(url);
    if (url && !id) throw new Error("Enter a Discord message link");
    if (authorId && !isDiscordAuthorId(authorId, this.localTestMode())) {
      throw new Error("Enter a valid Discord author ID");
    }
    const timestamp = this.localTestMode() ? this.eventDate() : id ? getDiscordMessageTimestamp(id) : undefined;
    if (!id) {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${authorId}\n${content}`));
      const fingerprint = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
      id = `paste-${fingerprint}`;
    }
    return { id, content, authorId, authorUsername: "", timestamp, url };
  }

  private updateLinked(candidateId: string, linked: boolean): void {
    this.result.update((result) => result && ({
      ...result,
      candidates: result.candidates.map((candidate) =>
        candidate.candidateId === candidateId ? { ...candidate, linked } : candidate),
    }));
  }

  private getError(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }

  private showError(error: unknown, fallback: string): void {
    console.error(fallback, error);
    this.error.set(this.getError(error, fallback));
  }
}
