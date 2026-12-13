import { ChangeDetectionStrategy, Component, inject, signal, type OnDestroy } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import type { FunctionReturnType } from "convex/server";
import { distinctUntilChanged, map } from "rxjs";

import type { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { DriverClass } from "@core/models/driver.model";
import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import { DashboardSeriesPenaltyListComponent } from "@features/dashboard/dashboard-series-penalty-list/dashboard-series-penalty-list.component";
import { BadgeComponent } from "@shared/components/badge/badge.component";
import { ButtonComponent } from "@shared/components/button/button.component";
import { CardComponent } from "@shared/components/card/card.component";
import { LoadingComponent } from "@shared/components/loading/loading.component";
import { PenaltyFormModalComponent } from "../series-management/penalty-form-modal.component";
import { SeriesPenaltyFormModalComponent } from "../series-management/series-penalty-form-modal.component";
import type {
  PenaltyForm,
  PenaltyThresholdForm,
  SeriesPenaltyForm,
} from "../series-management/series-management.models";

type Rule = FunctionReturnType<typeof api.seriesPenalties.listBySeries>[number];
type Incident = Doc<"penalties">;

@Component({
  selector: "app-series-penalties-page",
  standalone: true,
  imports: [
    RouterLink,
    DashboardSeriesPenaltyListComponent,
    BadgeComponent,
    ButtonComponent,
    CardComponent,
    LoadingComponent,
    PenaltyFormModalComponent,
    SeriesPenaltyFormModalComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./series-penalties-page.component.html",
})
export class SeriesPenaltiesPageComponent implements OnDestroy {
  private readonly convex = inject(ConvexService);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly api = this.convex.api;
  private request = 0;
  private nextThreshold = 0;

  readonly series = signal<Doc<"series"> | null | undefined>(undefined);
  readonly lists = signal<ReturnType<SeriesPenaltiesPageComponent["subscribeLists"]> | null>(null);
  readonly incident = signal<{ id: Incident["_id"] | null; form: PenaltyForm } | null>(null);
  readonly rule = signal<{ original?: Rule; form: SeriesPenaltyForm } | null>(null);
  readonly thresholds = signal<PenaltyThresholdForm[]>([]);
  readonly classes = signal<DriverClass[] | null>(null);
  readonly saving = signal(false);

  constructor() {
    inject(ActivatedRoute)
      .paramMap.pipe(
        map((params) => params.get("seriesId") as Id<"series"> | null),
        distinctUntilChanged(),
        takeUntilDestroyed(),
      )
      .subscribe((id) => void this.load(id));
  }

  ngOnDestroy(): void {
    ++this.request;
    this.unsubscribeLists();
  }

  private subscribeLists(seriesId: Id<"series">) {
    return {
      incidents: this.convex.createReactiveQuery(this.api.penalties.getBySeries, { seriesId }),
      rules: this.convex.createReactiveQuery(this.api.seriesPenalties.listBySeries, { seriesId }),
    };
  }

  private unsubscribeLists(): void {
    const lists = this.lists();
    lists?.incidents.unsubscribe();
    lists?.rules.unsubscribe();
    this.lists.set(null);
  }

  private async load(id: Id<"series"> | null): Promise<void> {
    const request = ++this.request;
    this.unsubscribeLists();
    this.close();
    this.series.set(undefined);
    try {
      const series = id ? await this.convex.query(this.api.series.getById, { id }) : null;
      if (request !== this.request) return;
      this.series.set(series);
      if (series) this.lists.set(this.subscribeLists(series._id));
    } catch (error) {
      if (request !== this.request) return;
      console.error("Failed to load series", error);
      this.series.set(null);
    }
  }

  close(): void {
    this.incident.set(null);
    this.rule.set(null);
    this.classes.set(null);
    this.thresholds.set([]);
  }

  openIncident(p?: Incident): void {
    const series = this.series();
    if (!series) return;
    this.incident.set({
      id: p?._id ?? null,
      form: {
        seriesId: series._id,
        name: p?.name ?? "",
        timePenalty: p?.timePenalty ?? 0,
        timePenaltyLap1: p?.timePenaltyLap1 ?? p?.timePenalty ?? 0,
        selfReportReduction: p?.selfReportReduction ?? 0,
        licensePoints: p?.licensePoints ?? 0,
        selfReportLicensePointReduction: p?.selfReportLicensePointReduction ?? 0,
        allowNoDriverAtFault: p?.allowNoDriverAtFault ?? false,
      },
    });
  }

  async saveIncident(): Promise<void> {
    const editor = this.incident();
    if (!editor) return;
    const { seriesId, ...fields } = editor.form;
    fields.name = fields.name.trim();
    fields.timePenaltyLap1 ??= fields.timePenalty;
    fields.selfReportReduction ??= 0;
    fields.selfReportLicensePointReduction ??= 0;
    if (!seriesId || !fields.name || Object.values(fields).some((value) => value == null)) {
      this.toast.error("Enter a name and all penalty values.");
      return;
    }
    await this.write(async (currentUserId) => {
      if (editor.id) {
        await this.convex.mutation(this.api.penalties.update, { currentUserId, id: editor.id, ...fields });
      } else {
        await this.convex.mutation(this.api.penalties.create, { currentUserId, seriesId, ...fields });
      }
      if (this.incident() === editor) this.close();
    });
  }

  async openRule(original?: Rule): Promise<void> {
    const series = this.series();
    if (!series) return;
    const editor = {
      original,
      form: {
        seriesId: series._id,
        penaltyName: original?.penaltyName ?? "",
        penaltyDescription: original?.penaltyDescription ?? "",
      },
    };
    this.rule.set(editor);
    this.classes.set(null);
    this.thresholds.set(
      original?.thresholds.map((t) => ({
        id: t._id,
        threshold: t.threshold,
        requiresReview: t.requiresReview ?? false,
        selectedDriverClasses: [...t.driverClassIds],
      })) ?? [],
    );
    try {
      const classes = await this.convex.query(this.api.driverClasses.getDriverClassesWithUsage, {
        seriesId: series._id,
      });
      if (this.rule() === editor) this.classes.set(classes);
    } catch (error) {
      if (this.rule() !== editor) return;
      console.error("Failed to load driver classes", error);
      this.toast.error("Unable to load driver classes.");
      this.close();
    }
  }

  addThreshold(): void {
    this.thresholds.update((rows) => [
      ...rows,
      {
        id: `new-${++this.nextThreshold}`,
        threshold: 1,
        requiresReview: false,
        selectedDriverClasses: [],
      },
    ]);
  }

  removeThreshold(id: string): void {
    this.thresholds.update((rows) => rows.filter((row) => row.id !== id));
  }

  changeClasses({ id, options }: { id: string; options: string[] }): void {
    this.thresholds.update((rows) =>
      rows.map((row) => (row.id === id ? { ...row, selectedDriverClasses: options } : row)),
    );
  }

  async saveRule(): Promise<void> {
    const editor = this.rule();
    if (!editor || !this.classes()) return;
    const { seriesId, penaltyDescription } = editor.form;
    const penaltyName = editor.form.penaltyName.trim();
    const rows = this.thresholds().map((row) => ({ ...row }));
    if (
      !seriesId ||
      !penaltyName ||
      !rows.length ||
      rows.some((row) => !(row.threshold > 0) || !row.selectedDriverClasses.length)
    ) {
      this.toast.error("Enter a name, positive points and driver classes for every threshold.");
      return;
    }
    await this.write(async (currentUserId) => {
      const fields = { currentUserId, penaltyName, penaltyDescription };
      const rules = this.api.seriesPenalties;
      const thresholds = this.api.seriesPenaltyThresholds;
      const original = editor.original;
      const seriesPenaltyId = original
        ? await this.convex.mutation(rules.update, { ...fields, id: original._id })
        : await this.convex.mutation(rules.create, { ...fields, seriesId });
      const existing = original?.thresholds ?? [];
      for (const row of rows) {
        const args = {
          currentUserId,
          threshold: row.threshold,
          requiresReview: row.requiresReview,
          driverClassIds: row.selectedDriverClasses as Id<"driverClasses">[],
        };
        const match = existing.find((t) => t._id === row.id);
        if (match) {
          await this.convex.mutation(thresholds.update, { ...args, id: match._id });
        } else {
          await this.convex.mutation(thresholds.create, { ...args, seriesPenaltyId });
        }
      }
      for (const { _id: id } of existing) {
        if (!rows.some((row) => row.id === id)) {
          await this.convex.mutation(thresholds.remove, { currentUserId, id });
        }
      }
      if (this.rule() === editor) this.close();
    });
  }

  async remove(p: Incident | Rule): Promise<void> {
    if (!confirm(`Delete "${"thresholds" in p ? p.penaltyName : p.name}"?`)) return;
    await this.write(async (currentUserId) => {
      if ("thresholds" in p) {
        for (const { _id: id } of p.thresholds) {
          await this.convex.mutation(this.api.seriesPenaltyThresholds.remove, { currentUserId, id });
        }
        await this.convex.mutation(this.api.seriesPenalties.remove, { currentUserId, id: p._id });
      } else {
        await this.convex.mutation(this.api.penalties.remove, { currentUserId, id: p._id });
      }
    });
  }

  private async write(action: (userId: Id<"users">) => Promise<void>): Promise<void> {
    if (this.saving()) return;
    const userId = this.auth.getUserId();
    if (!userId) {
      this.toast.error("Sign in to manage penalties.");
      return;
    }
    this.saving.set(true);
    try {
      await action(userId);
      this.toast.success("Penalty changes saved.");
    } catch (error) {
      console.error("Failed to save penalty changes", error);
      this.toast.error("Could not save all changes. Check the penalty list before retrying.");
    } finally {
      this.saving.set(false);
    }
  }
}
