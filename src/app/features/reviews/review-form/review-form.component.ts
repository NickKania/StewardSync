import {
  Component,
  inject,
  OnInit,
  OnDestroy,
  signal,
  computed,
  Input,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { Router, RouterLink } from "@angular/router";
import {
  FormBuilder,
  FormGroup,
  Validators,
  ReactiveFormsModule,
  FormsModule,
} from "@angular/forms";
import { ConvexService } from "@core/services/convex.service";
import { AuthService } from "@core/services/auth.service";
import { NavigationService } from "@core/services/navigation.service";
import { ToastService } from "@core/services/toast.service";
import { CardComponent } from "@shared/components/card/card.component";
import { ButtonComponent } from "@shared/components/button/button.component";
import { BadgeComponent } from "@shared/components/badge/badge.component";
import { LoadingComponent } from "@shared/components/loading/loading.component";
import { ModalComponent } from "@shared/components/modal/modal.component";
import { SearchSelectComponent } from "@shared/components/search-select/search-select.component";
import { ToggleComponent } from "@shared/components/toggle/toggle.component";
import { DateFormatPipe, TimeAgoPipe } from "@shared/pipes/date-format.pipe";
import { Penalty } from "@core/models/series.model";
import { SelectOption } from "@shared/components/select/select.component";
import { User } from "@app/core/models";
import { currentSelfReportDecision } from "@core/utils/self-report-decision";
import type { Id } from "@convex/_generated/dataModel";
import { FINALIZATION_ROLES } from "@core/models/route-roles";

import { LinkedSelfReportBannerComponent } from "../../reports/linked-self-report-banner/linked-self-report-banner.component";

@Component({
  selector: "app-review-form",
  standalone: true,
  imports: [
    CommonModule,
    LinkedSelfReportBannerComponent,
    RouterLink,
    ReactiveFormsModule,
    FormsModule,
    CardComponent,
    ButtonComponent,
    BadgeComponent,
    LoadingComponent,
    ModalComponent,
    SearchSelectComponent,
    ToggleComponent,
    DateFormatPipe,
    TimeAgoPipe,
  ],
  template: `
    <div class="space-y-6">
      @if (loading()) {
        <app-loading text="Loading report..." />
      } @else if (report()) {
        <!-- Header -->
        <div
          class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4"
        >
          <div>
            <h1 class="text-2xl font-bold text-gray-900 dark:text-gray-100">
              Review Incident
            </h1>
            <p class="text-gray-500 mt-1 dark:text-gray-400">
              {{ report()?.event?.trackName }} -
              {{ getSessionName(report()?.race) }}
            </p>
          </div>
          <a [routerLink]="['/reports', report()?._id]">
            <app-button variant="secondary">View Full Report</app-button>
          </a>
        </div>

        <div class="grid lg:grid-cols-3 gap-6">
          <!-- Review form -->
          <div class="lg:col-span-2">
            <form [formGroup]="form" (ngSubmit)="onSubmit()">
              <app-card title="Your Review" [overflowHidden]="false">
                <div class="space-y-4">
                  <!-- Incident description (editable copy) -->
                  <div>
                    <label class="label">Incident Description</label>
                    <textarea
                      formControlName="incidentDescription"
                      class="input min-h-[100px]"
                      [class.input-error]="
                        form.get('incidentDescription')?.invalid &&
                        form.get('incidentDescription')?.touched
                      "
                      placeholder="Describe the incident as you see it..."
                      rows="4"
                    ></textarea>
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      You can modify the incident description if needed
                    </p>
                  </div>

                  <!-- Review notes -->
                  <div>
                    <label class="label"
                      >Review Notes
                      @if (form.get("candidateForStandardization")?.value) {
                        <span class="text-danger">*</span>
                      }
                    </label>
                    <textarea
                      formControlName="reviewNotes"
                      class="input min-h-[120px]"
                      [class.input-error]="
                        form.get('reviewNotes')?.invalid &&
                        form.get('reviewNotes')?.touched
                      "
                      placeholder="Your assessment of the incident, findings, and observations..."
                      rows="5"
                    ></textarea>
                    @if (
                      form.get("reviewNotes")?.invalid &&
                      form.get("reviewNotes")?.touched
                    ) {
                      <p class="mt-1 text-sm text-danger">
                        Review notes are required when marking for
                        standardization
                      </p>
                    }
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Not public facing - internal use only
                    </p>
                  </div>

                  <!-- Recommended penalty -->
                  <div>
                    <label class="label">Recommended Penalty</label>
                    <select
                      formControlName="recommendedPenalty"
                      class="input"
                      [class.input-error]="
                        form.get('recommendedPenalty')?.invalid &&
                        form.get('recommendedPenalty')?.touched
                      "
                    >
                      <option value="">Select penalty</option>
                      @for (
                        penalty of availablePenalties();
                        track penalty._id
                      ) {
                        <option [value]="penalty._id">
                          {{ penalty.name }}
                        </option>
                      }
                    </select>
                    @if (
                      form.get("recommendedPenalty")?.invalid &&
                      form.get("recommendedPenalty")?.touched
                    ) {
                      <p class="mt-1 text-sm text-danger">
                        Recommended penalty is required
                      </p>
                    }
                    @if (availablePenalties().length === 0) {
                      <p class="text-xs text-warning mt-1">
                        No penalties configured for this series
                      </p>
                    }
                  </div>

                  <!-- At fault driver -->
                  <div>
                    <app-search-select
                      formControlName="atFaultDriverId"
                      label="At Fault Driver"
                      [options]="driverOptions()"
                      placeholder="Search drivers by name or number..."
                    />
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Pre-selected to reported driver, change if different
                    </p>
                  </div>

                  <!-- Self report toggle -->
                  <div>
                    <app-toggle
                      formControlName="isSelfReport"
                      label="Self Report"
                      hint="Driver self reported?"
                    />
                    <app-linked-self-report-banner
                      [report]="report()"
                      [inline]="true"
                    />
                  </div>

                  <!-- Adjusted toggle -->
                  <div>
                    <app-toggle
                      formControlName="isAdjusted"
                      label="Adjusted"
                      hint="Incident description was adjusted?"
                    />
                  </div>

                  <!-- Candidate for standardization -->
                  <div>
                    <label
                      class="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"
                    >
                      <input
                        type="checkbox"
                        formControlName="candidateForStandardization"
                        class="rounded border-gray-300 dark:border-gray-700"
                      />
                      Candidate for standardization
                    </label>
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Optional: Mark if this incident would be a good example
                      for standardization
                    </p>
                  </div>

                  <!-- Adjusted reason (conditionally shown) -->
                  @if (form.get("isAdjusted")?.value) {
                    <div>
                      <label class="label">Adjusted Reason *</label>
                      <textarea
                        formControlName="adjustedReason"
                        class="input min-h-[80px]"
                        placeholder="Explain why the incident was adjusted..."
                        rows="3"
                      ></textarea>
                      <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                        This will be added as a note to the incident description
                      </p>
                    </div>
                  }

                  <!-- Video timestamp -->
                  <div>
                    <label class="label">Video/Replay Timestamp</label>
                    <input
                      type="text"
                      formControlName="videoTimestamp"
                      class="input"
                      placeholder="e.g., 1:23:45 or Lap 15, T3 Entry"
                    />
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Optional: Reference to video evidence
                    </p>
                  </div>

                  <!-- Second steward -->
                  <div>
                    <app-search-select
                      formControlName="secondStewardId"
                      label="Second Steward (Optional)"
                      [options]="stewardOptions()"
                      placeholder="Search stewards by name..."
                    />
                    @if (form.get("secondStewardId")?.value) {
                      <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                        Linked review with
                        {{
                          getSecondStewardLabel(
                            form.get("secondStewardId")?.value
                          )
                        }}
                      </p>
                    }
                    @if (shouldWarnSecondStewardRelink()) {
                      <p class="text-xs text-warning-text mt-1">
                        This steward already has a review on this report. Saving
                        changes will relink to that existing review.
                      </p>
                    }
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Stewards involved as drivers in this incident are excluded
                      from the list
                    </p>
                  </div>
                </div>

                <!-- Footer -->
                <div
                  card-footer
                  class="px-6 py-4 bg-gray-50 border-t border-gray-200 flex flex-col sm:flex-row justify-between gap-3 dark:bg-gray-800 dark:border-gray-700"
                >
                  <div class="flex flex-col sm:flex-row gap-3">
                    @if (canRejectReport()) {
                      <app-button
                        type="button"
                        variant="danger"
                        (onClick)="showRejectModal = true"
                      >
                        Reject Report
                      </app-button>
                    }
                    <app-button
                      type="button"
                      variant="secondary"
                      (onClick)="cancel()"
                    >
                      Cancel
                    </app-button>
                  </div>
                  <div class="flex gap-3">
                    <app-button
                      type="submit"
                      variant="primary"
                      [loading]="submitting()"
                      [disabled]="form.invalid"
                    >
                      {{ primaryActionLabel() }}
                    </app-button>
                  </div>
                </div>
              </app-card>
            </form>

            <!-- Existing reviews -->
            @if (existingReviews().length > 0) {
              <app-card title="Other Reviews" class="mt-6">
                <div class="space-y-4">
                  @for (review of existingReviews(); track review._id) {
                    <div class="p-4 bg-gray-50 rounded-lg dark:bg-gray-800">
                      <div class="flex items-start justify-between mb-3">
                        <div>
                          <p
                            class="font-medium text-gray-900 dark:text-gray-100"
                          >
                            {{
                              review.reviewer?.officialName ||
                                review.reviewer?.name
                            }}
                          </p>
                          @if (review.linkedReview) {
                            <p class="text-xs text-gray-500 dark:text-gray-400">
                              Joint review with
                              {{
                                review.linkedReview.reviewer?.officialName ||
                                  review.linkedReview.reviewer?.name
                              }}
                            </p>
                          }
                          <p class="text-sm text-gray-500 dark:text-gray-400">
                            {{ review.reviewDate | timeAgo }}
                          </p>
                        </div>
                        @if (review.recommendedPenalty) {
                          <app-badge variant="info">
                            {{
                              review.recommendedPenaltyObj.name.replace(
                                "_",
                                " "
                              )
                            }}
                          </app-badge>
                        }
                      </div>
                      @if (review.candidateForStandardization) {
                        <div class="mb-3">
                          <app-badge variant="warning"
                            >Candidate for standardization</app-badge
                          >
                        </div>
                      }
                      <p
                        class="text-gray-700 text-sm whitespace-pre-wrap dark:text-gray-300"
                      >
                        {{ review.reviewNotes }}
                        @if (review.isAdjusted && review.adjustedReason) {
                          <br /><span class="text-warning-text"
                            >[Adjusted: {{ review.adjustedReason }}]</span
                          >
                        }
                      </p>
                    </div>
                  }
                </div>
              </app-card>
            }
          </div>

          <!-- Sidebar with report details -->
          <div class="space-y-6">
            <app-card title="Incident Details">
              <dl class="space-y-4">
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Ticket Number
                  </dt>
                  <dd class="font-medium text-gray-900 dark:text-gray-100">
                    {{ report()?.reportId || "N/A" }}
                  </dd>
                </div>
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Reported Driver
                  </dt>
                  <dd class="font-medium text-gray-900 dark:text-gray-100">
                    {{ report()?.reportedDriver?.driverName }}
                  </dd>
                  <dd class="text-sm text-gray-500 dark:text-gray-400">
                    {{ report()?.reportedDriver?.driverNumber !== undefined ? "#" + report()?.reportedDriver?.driverNumber : "No car number" }}
                  </dd>
                </div>
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Reported By
                  </dt>
                  <dd class="font-medium text-gray-900 dark:text-gray-100">
                    {{
                      report()?.reportingUser?.officialName ||
                        report()?.reportingUser?.name ||
                        "Unknown User"
                    }}
                  </dd>
                  @if (report()?.isStewardReported) {
                    <dd class="text-sm text-gray-500 dark:text-gray-400">
                      <app-badge variant="info" size="sm">Steward</app-badge>
                    </dd>
                  }
                </div>
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Location
                  </dt>
                  <dd class="font-medium text-gray-900 dark:text-gray-100">
                    Lap {{ report()?.lap }}, Turn {{ report()?.turn }}
                  </dd>
                </div>
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Video Link
                  </dt>
                  <dd class="font-medium text-gray-900 dark:text-gray-100">
                    @if (report()?.videoLink) {
                      <a
                        [href]="report()?.videoLink"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="text-blue-600 hover:underline dark:text-blue-400"
                      >
                        {{ report()?.videoLink }}
                      </a>
                    } @else {
                      Not provided
                    }
                  </dd>
                </div>
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Video Timestamp
                  </dt>
                  <dd class="font-medium text-gray-900 dark:text-gray-100">
                    {{ report()?.videoTimestamp || "Not provided" }}
                  </dd>
                </div>
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Filed
                  </dt>
                  <dd class="text-gray-900 dark:text-gray-100">
                    {{ report()?.reportDate | dateFormat: "PPp" }}
                  </dd>
                </div>
              </dl>
            </app-card>

            <app-card title="Original Description">
              <p
                class="text-gray-700 text-sm whitespace-pre-wrap dark:text-gray-300"
              >
                {{ report()?.description }}
              </p>
            </app-card>
          </div>
        </div>
      } @else {
        <app-card>
          <div class="text-center py-12">
            <p class="text-gray-500 dark:text-gray-400">Report not found</p>
            <app-button
              class="mt-4 inline-flex"
              variant="primary"
              (onClick)="goBackToReviews()"
            >
              Back to Reviews
            </app-button>
          </div>
        </app-card>
      }
    </div>

    <!-- Reject confirmation modal -->
    <app-modal
      [isOpen]="showRejectModal"
      title="Reject Report"
      (close)="showRejectModal = false"
    >
      <p class="text-gray-600 mb-4 dark:text-gray-300">
        Are you sure you want to reject this report? This action cannot be
        undone.
      </p>
      <div>
        <label class="label">Rejection Reason</label>
        <textarea
          [(ngModel)]="rejectionReason"
          class="input min-h-[80px]"
          placeholder="Explain why this report is being rejected..."
          rows="3"
        ></textarea>
      </div>
      <div
        modal-footer
        class="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end gap-3 dark:bg-gray-800 dark:border-gray-700"
      >
        <app-button variant="secondary" (onClick)="showRejectModal = false">
          Cancel
        </app-button>
        <app-button
          variant="danger"
          [loading]="submitting()"
          [disabled]="!rejectionReason"
          (onClick)="rejectReport()"
        >
          Reject Report
        </app-button>
      </div>
    </app-modal>
  `,
})
export class ReviewFormComponent implements OnInit, OnDestroy {
  @Input() reportId!: string;
  readonly NO_DRIVER_OPTION_VALUE = "__NO_DRIVER__";

  private fb = inject(FormBuilder);
  private convex = inject(ConvexService);
  private navigationService = inject(NavigationService);
  private router = inject(Router);
  private toast = inject(ToastService);
  authService = inject(AuthService);

  form: FormGroup;
  report = signal<any>(null);
  currentUserReview = signal<any>(null);
  isReportingUser = signal(false);
  availablePenalties = signal<Penalty[]>([]);
  selectedRecommendedPenaltyId = signal<string>("");
  existingReviews = signal<any[]>([]);
  stewards = signal<any[]>([]);
  drivers = signal<any[]>([]);
  loading = signal(true);
  submitting = signal(false);
  showRejectModal = false;
  rejectionReason = "";
  secondStewardUnsubscribe: (() => void) | null = null;
  primaryActionLabel = computed(() =>
    this.currentUserReview() ? "Save Changes" : "Submit Review",
  );
  selectedPenaltyAllowsNoDriver = computed(() => {
    const selectedPenaltyId = this.selectedRecommendedPenaltyId();
    if (!selectedPenaltyId) {
      return false;
    }

    const selectedPenalty = this.availablePenalties().find(
      (penalty) => String(penalty._id) === String(selectedPenaltyId),
    );
    return Boolean(selectedPenalty?.allowNoDriverAtFault);
  });

  availableStewards = computed(() => {
    const currentUserId = this.authService.getUserId();
    if (!currentUserId) return this.stewards();

    return this.stewards().filter(
      (s) => String(s._id) !== String(currentUserId),
    );
  });

  canRejectReport(): boolean {
    return this.authService.hasRole(...FINALIZATION_ROLES);
  }

  stewardOptions = computed(() => {
    const currentUserId = this.authService.getUserId();
    const report = this.report();

    if (!currentUserId || !report) {
      return [{ value: "", label: "Reviewing alone" }];
    }

    return [
      { value: "", label: "Reviewing alone" },
      ...this.stewards()
        .filter((steward: User) => {
          // Exclude current user
          if (String(steward._id) === String(currentUserId)) return false;

          // Exclude stewards who are involved as the reporting user or driver
          if (
            report.reportingUserId &&
            String(steward._id) === String(report.reportingUserId)
          ) {
            return false;
          }

          const reportedDriverUserId = report.reportedDriver?.userId;
          if (
            reportedDriverUserId &&
            String(steward._id) === String(reportedDriverUserId)
          ) {
            return false;
          }

          return true;
        })
        .map((steward: User) => ({
          value: steward._id,
          label: `${steward.officialName ?? steward.name} (${steward.role?.displayName || "Unknown"})`,
        })),
    ];
  });

  private unsubscribes: (() => void)[] = [];
  private penaltiesUnsubscribe: (() => void) | null = null;
  private driversUnsubscribe?: () => void;
  private driverSeriesId?: Id<"series">;

  constructor() {
    this.form = this.fb.group({
      incidentDescription: ["", Validators.required],
      reviewNotes: [""],
      recommendedPenalty: ["", Validators.required],
      atFaultDriverId: [""],
      videoTimestamp: [""],
      secondStewardId: [""],
      isSelfReport: [false],
      isAdjusted: [false],
      candidateForStandardization: [false],
      adjustedReason: [""],
    });

    this.form.get("isAdjusted")?.valueChanges.subscribe((isAdjusted) => {
      this.updateAdjustedReasonValidation(isAdjusted);
    });
    this.form
      .get("recommendedPenalty")
      ?.valueChanges.subscribe((penaltyId: string) => {
        this.onRecommendedPenaltyChange(penaltyId);
      });
    this.form
      .get("candidateForStandardization")
      ?.valueChanges.subscribe((candidate: boolean) => {
        this.updateReviewNotesValidation(candidate);
      });
  }

  ngOnInit(): void {
    this.loadReport();
    this.loadStewards();
    this.loadSavedSteward();
  }

  private updateReviewNotesValidation(candidate: boolean): void {
    const reviewNotesControl = this.form.get("reviewNotes");
    if (!reviewNotesControl) return;

    if (candidate) {
      reviewNotesControl.setValidators([Validators.required]);
    } else {
      reviewNotesControl.clearValidators();
    }
    reviewNotesControl.updateValueAndValidity();
  }

  private updateAdjustedReasonValidation(isAdjusted: boolean): void {
    const adjustedReasonControl = this.form.get("adjustedReason");
    if (!adjustedReasonControl) return;

    if (isAdjusted) {
      adjustedReasonControl.setValidators([Validators.required]);
    } else {
      adjustedReasonControl.clearValidators();
    }
    adjustedReasonControl.updateValueAndValidity();
  }

  private loadDrivers(seriesId?: Id<"series">): void {
    if (this.driverSeriesId === seriesId) return;
    this.driversUnsubscribe?.();
    this.driversUnsubscribe = undefined;
    this.driverSeriesId = seriesId;
    this.drivers.set([]);
    if (seriesId) {
      this.driversUnsubscribe = this.convex.createReactiveQuery(
        this.convex.api.drivers.getByChampionship,
        { championshipId: seriesId },
        (data) => this.drivers.set(data),
      ).unsubscribe;
    }
  }

  readonly seriesDrivers = computed(() => {
    const seriesId = this.report()?.event?.seriesId;
    if (!seriesId) {
      return [];
    }

    return this.drivers().filter(
      (driver) => String(driver.championshipId) === String(seriesId),
    );
  });

  readonly driverOptions = computed<SelectOption[]>(() => {
    const options = this.seriesDrivers().map((driver) => ({
      value: String(driver._id),
      label:
        driver.driverName +
        (driver.driverNumber === undefined
          ? ""
          : " (#" + driver.driverNumber + ")"),
    }));

    return this.selectedPenaltyAllowsNoDriver()
      ? [{ value: this.NO_DRIVER_OPTION_VALUE, label: "No Driver" }, ...options]
      : options;
  });

  ngOnDestroy(): void {
    this.driversUnsubscribe?.();
    this.unsubscribes.forEach((unsub) => unsub());
    if (this.penaltiesUnsubscribe) {
      this.penaltiesUnsubscribe();
    }
  }

  private loadReport(): void {
    if (!this.reportId) {
      this.loading.set(false);
      return;
    }

    const reportQuery = this.convex.createReactiveQuery(
      this.convex.api.reports.getById,
      { reportId: this.reportId as any },
      (data) => {
        const previousReport = this.report();
        const incidentChanged = previousReport && data &&
          previousReport.incidentChangedAt !== data.incidentChangedAt;
        this.report.set(data);
        this.loadDrivers(data?.event?.seriesId);

        // Pre-fill incident description (only if control is pristine and value has changed)
        if (data) {
          const currentUserId = this.authService.getUserId();
          const isReportingUser =
            currentUserId &&
            String(currentUserId) === String(data.reportingUserId);
          this.isReportingUser.set(Boolean(isReportingUser));

          const currentUserReview = currentUserId
            ? (data.reviews || []).find(
                (review: any) =>
                  String(review.userId) === String(currentUserId),
              )
            : null;
          this.currentUserReview.set(currentUserReview || null);

          const incidentControl = this.form.get("incidentDescription");
          const newValue =
            currentUserReview?.incidentDescription ?? data.description;

          if (
            incidentControl &&
            incidentControl.pristine &&
            incidentControl.value !== newValue
          ) {
            incidentControl.setValue(newValue);
          }

          const atFaultDriverControl = this.form.get("atFaultDriverId");
          if (atFaultDriverControl && atFaultDriverControl.pristine) {
            const atFaultDriverValue = currentUserReview?.isNoDriverAtFault
              ? this.NO_DRIVER_OPTION_VALUE
              : (currentUserReview?.atFaultDriverId ?? data.reportedDriverId);
            if (atFaultDriverValue) {
              atFaultDriverControl.setValue(atFaultDriverValue);
            }
          }

          if (currentUserReview) {
            const fieldsToPatch: Record<string, any> = {};
            const mappings: [string, any][] = [
              ["reviewNotes", currentUserReview.reviewNotes || ""],
              ["recommendedPenalty", currentUserReview.recommendedPenalty || ""],
              ["videoTimestamp", currentUserReview.videoTimestamp || ""],
              [
                "secondStewardId",
                currentUserReview.linkedReview?.userId ||
                  currentUserReview.linkedReviewId ||
                  "",
              ],
              ["isAdjusted", Boolean(currentUserReview.isAdjusted)],
              [
                "candidateForStandardization",
                Boolean(currentUserReview.candidateForStandardization),
              ],
              ["adjustedReason", currentUserReview.adjustedReason || ""],
            ];

            for (const [controlName, value] of mappings) {
              const control = this.form.get(controlName);
              if (control && control.pristine) {
                fieldsToPatch[controlName] = value;
              }
            }

            if (Object.keys(fieldsToPatch).length > 0) {
              this.form.patchValue(fieldsToPatch);
            }

            if (
              currentUserReview.isAdjusted !== undefined &&
              this.form.get("isAdjusted")?.pristine
            ) {
              this.updateAdjustedReasonValidation(
                Boolean(currentUserReview.isAdjusted),
              );
            }
          }

          // Filter out current user's review if exists
          const otherReviews = (data.reviews || []).filter(
            (r: any) => r.userId !== currentUserId,
          );
          this.existingReviews.set(otherReviews);

          const selfReportControl = this.form.get("isSelfReport");
          const otherReviewConflict = otherReviews.some((review) => currentSelfReportDecision(review, data) === false);
          const selfReportDefault =
            currentSelfReportDecision(currentUserReview, data) ?? (data.isSelfReport === true && !otherReviewConflict);
          if (incidentChanged) selfReportControl?.markAsPristine();
          if (selfReportControl?.pristine && selfReportControl.value !== selfReportDefault) {
            selfReportControl.setValue(selfReportDefault);
          }

          // If there's exactly one other review and current user hasn't reviewed yet,
          // pre-fill the form with that review's data
          if (!currentUserReview && otherReviews.length === 1) {
            const firstReview = otherReviews[0];
            const prefillFields: Record<string, any> = {};
            const descControl = this.form.get("incidentDescription");
            if (descControl && descControl.pristine) {
              prefillFields["incidentDescription"] =
                firstReview.incidentDescription || "";
            }
            const penaltyControl = this.form.get("recommendedPenalty");
            if (penaltyControl && penaltyControl.pristine) {
              prefillFields["recommendedPenalty"] =
                firstReview.recommendedPenalty || "";
            }
            if (Object.keys(prefillFields).length > 0) {
              this.form.patchValue(prefillFields);
            }
          }

          // Load penalties for this series
          if (data?.event?.seriesId) {
            this.loadPenalties(data.event.seriesId);
          }
        }

        this.loading.set(false);
      }
    );
    this.unsubscribes.push(reportQuery.unsubscribe);
  }

  private loadPenalties(seriesId: string): void {
    if (this.penaltiesUnsubscribe) {
      this.penaltiesUnsubscribe();
      this.penaltiesUnsubscribe = null;
    }

    const penaltiesQuery = this.convex.createReactiveQuery(
      this.convex.api.penalties.getBySeries,
      { seriesId: seriesId as any },
      (data) => {
        this.availablePenalties.set(data);
        this.enforceAtFaultDriverSelection();
      }
    );
    this.penaltiesUnsubscribe = penaltiesQuery.unsubscribe;
  }

  private onRecommendedPenaltyChange(penaltyId: string): void {
    this.selectedRecommendedPenaltyId.set(String(penaltyId || ""));
    this.enforceAtFaultDriverSelection();
  }

  private enforceAtFaultDriverSelection(): void {
    const atFaultDriverControl = this.form.get("atFaultDriverId");
    if (!atFaultDriverControl) {
      return;
    }
    if (this.availablePenalties().length === 0) {
      return;
    }

    const isNoDriverSelected =
      atFaultDriverControl.value === this.NO_DRIVER_OPTION_VALUE;
    if (!isNoDriverSelected || this.selectedPenaltyAllowsNoDriver()) {
      return;
    }

    const reportedDriverId = this.report()?.reportedDriverId;
    atFaultDriverControl.setValue(
      reportedDriverId ? String(reportedDriverId) : "",
    );
  }

  private loadStewards(): void {
    const stewardsQuery = this.convex.createReactiveQuery(
      this.convex.api.users.listStewards,
      {},
      (data) => {
        this.stewards.set(data);
      }
    );
    this.unsubscribes.push(stewardsQuery.unsubscribe);
  }

  private loadSavedSteward(): void {
    const savedStewardId = localStorage.getItem("selectedSecondSteward");
    const currentUserId = this.authService.getUserId();
    const report = this.report();

    // Don't load saved steward if:
    // 1. No saved steward exists
    // 2. Current user is not authenticated
    // 3. No report data available yet
    if (!savedStewardId || !currentUserId || !report) {
      localStorage.removeItem("selectedSecondSteward");
      return;
    }

    // If saved steward matches reporting user, it would cause a conflict
    if (
      report.reportingUserId &&
      String(savedStewardId) === String(report.reportingUserId)
    ) {
      localStorage.removeItem("selectedSecondSteward");
      this.form.patchValue({ secondStewardId: "" });
      return;
    }

    // If saved steward is current user (user shouldn't review their own review)
    if (String(savedStewardId) === String(currentUserId)) {
      localStorage.removeItem("selectedSecondSteward");
      this.form.patchValue({ secondStewardId: "" });
      return;
    }

    // Also check if saved steward is linked to reported driver
    const reportedDriverUserId = report.reportedDriver?.userId;
    if (
      reportedDriverUserId &&
      String(savedStewardId) === String(reportedDriverUserId)
    ) {
      localStorage.removeItem("selectedSecondSteward");
      this.form.patchValue({ secondStewardId: "" });
      return;
    }

    // Also check if saved steward is linked to reporting driver
    const reportingDriverUserId = report.reportingDriver?.userId;
    if (
      reportingDriverUserId &&
      String(savedStewardId) === String(reportingDriverUserId)
    ) {
      localStorage.removeItem("selectedSecondSteward");
      this.form.patchValue({ secondStewardId: "" });
      return;
    }

    // Disconnects valueChanges subscription before patching to prevent re-saving
    const secondStewardControl = this.form.get("secondStewardId");
    if (secondStewardControl) {
      const subscription = secondStewardControl.valueChanges.subscribe(
        (value) => {
          this.saveStewardSelection(value);
        },
      );
      this.unsubscribes.push(() => subscription.unsubscribe());
    }

    this.form.patchValue({ secondStewardId: savedStewardId });
  }

  private saveStewardSelection(stewardId: string): void {
    const report = this.report();
    const currentUserId = this.authService.getUserId();

    if (!stewardId) {
      localStorage.removeItem("selectedSecondSteward");
      return;
    }

    if (!currentUserId) {
      localStorage.setItem("selectedSecondSteward", stewardId);
      return;
    }

    const reportedDriver = report.reportedDriver
      ? this.drivers().find((d) => d._id === report.reportedDriver)
      : null;
    const reportedDriverUserId = reportedDriver?.userId;

    if (String(stewardId) === String(reportedDriverUserId)) {
      localStorage.setItem("selectedSecondSteward", stewardId);
      return;
    }

    localStorage.setItem("selectedSecondSteward", stewardId);
  }

  async onSubmit(): Promise<void> {
    await this.submitReview({ redirectTo: ["/reviews", "queue"] });
  }

  private async submitReview(options: {
    redirectTo: readonly string[];
    queryParams?: Record<string, string>;
  }): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    this.submitting.set(true);

    try {
      const userId = this.authService.getUserId();
      if (!userId) {
        throw new Error("Not authenticated");
      }

      const expectedIncidentChangedAt = this.report()?.incidentChangedAt ?? null;
      const formValue = this.form.value;
      const isNoDriverAtFault =
        formValue.atFaultDriverId === this.NO_DRIVER_OPTION_VALUE;
      const currentUserReview = this.currentUserReview();
      const useUpdate = Boolean(currentUserReview);

      const updatePayload = {
        reviewId: currentUserReview?._id,
        userId,
        expectedIncidentChangedAt,
        incidentDescription: formValue.incidentDescription,
        reviewNotes: formValue.reviewNotes,
        recommendedPenalty: formValue.recommendedPenalty || undefined,
        atFaultDriverId: isNoDriverAtFault
          ? undefined
          : formValue.atFaultDriverId || undefined,
        isNoDriverAtFault,
        videoTimestamp: formValue.videoTimestamp || undefined,
        isSelfReport: formValue.isSelfReport || false,
        isAdjusted: formValue.isAdjusted || false,
        candidateForStandardization:
          formValue.candidateForStandardization || false,
        adjustedReason:
          formValue.isAdjusted && formValue.adjustedReason
            ? formValue.adjustedReason
            : undefined,
      };

      const result = useUpdate
        ? formValue.secondStewardId
          ? await this.convex.mutation(
              this.convex.api.reviews.updateWithSecondSteward,
              {
                ...updatePayload,
                secondStewardId: formValue.secondStewardId,
              },
            )
          : await this.convex.mutation(
              this.convex.api.reviews.update,
              updatePayload,
            )
        : await this.convex.mutation(this.convex.api.reviews.create, {
            userId,
            expectedIncidentChangedAt,
            reportId: this.reportId as any,
            incidentDescription: formValue.incidentDescription,
            reviewNotes: formValue.reviewNotes,
            recommendedPenalty: formValue.recommendedPenalty || undefined,
            atFaultDriverId: isNoDriverAtFault
              ? undefined
              : formValue.atFaultDriverId || undefined,
            isNoDriverAtFault,
            videoTimestamp: formValue.videoTimestamp || undefined,
            secondStewardId: formValue.secondStewardId || undefined,
            isSelfReport: formValue.isSelfReport || false,
            isAdjusted: formValue.isAdjusted || false,
            candidateForStandardization:
              formValue.candidateForStandardization || false,
            adjustedReason:
              formValue.isAdjusted && formValue.adjustedReason
                ? formValue.adjustedReason
                : undefined,
          });

      if (typeof result !== "string" && !result.success) {
        this.toast.error(result.error);
        return;
      }

      this.toast.success(
        useUpdate
          ? "Review updated successfully"
          : "Review submitted successfully",
      );

      await this.router.navigate([...options.redirectTo], {
        queryParams: options.queryParams,
      });
    } catch (error: any) {
      this.toast.error(error.message || "Failed to submit review");
    } finally {
      this.submitting.set(false);
    }
  }

  getSecondStewardLabel(stewardId: string): string {
    if (!stewardId) return "Unknown Steward";
    const option = this.stewardOptions().find(
      (steward) => String(steward.value) === String(stewardId),
    );
    return option?.label ?? "Unknown Steward";
  }

  shouldWarnSecondStewardRelink(): boolean {
    const selectedStewardId = this.form.get("secondStewardId")?.value;
    if (!selectedStewardId) return false;

    const report = this.report();
    const currentUserReview = this.currentUserReview();
    if (!report || !currentUserReview) return false;

    const linkedReviewId = currentUserReview.linkedReviewId;
    const linkedReviewUserId = currentUserReview.linkedReview?.userId;

    if (
      linkedReviewUserId &&
      String(linkedReviewUserId) === String(selectedStewardId)
    ) {
      return false;
    }

    const existingReview = (report.reviews || []).find((review: any) => {
      if (String(review.userId) !== String(selectedStewardId)) {
        return false;
      }
      if (String(review._id) === String(currentUserReview._id)) {
        return false;
      }
      if (linkedReviewId && String(review._id) === String(linkedReviewId)) {
        return false;
      }
      return true;
    });

    return Boolean(existingReview);
  }

  async rejectReport(): Promise<void> {
    if (!this.rejectionReason) return;

    this.submitting.set(true);

    try {
      const result = await this.convex.mutation(
        this.convex.api.reports.reject,
        {
          currentUserId: this.authService.requireUserId(),
          reportId: this.reportId as any,
          finalDecision: this.rejectionReason,
        },
      );

      if (!result.success) {
        this.toast.error(result.error);
        this.submitting.set(false);
        return;
      }

      this.toast.success("Report rejected");
      this.showRejectModal = false;
      this.router.navigate(["/reviews", "queue"]);
    } catch (error: any) {
      this.toast.error(error.message || "Failed to reject report");
    } finally {
      this.submitting.set(false);
    }
  }

  cancel(): void {
    this.navigationService.goBack(["/reviews", "queue"]);
  }

  getSessionName(
    race: { sessionName?: string; raceNumber?: number } | null | undefined,
  ): string {
    if (race?.sessionName?.trim()) return race.sessionName.trim();
    if (typeof race?.raceNumber === "number") return `Race ${race.raceNumber}`;
    return "Session";
  }

  goBackToReviews(): void {
    this.navigationService.goBack(["/reviews", "queue"]);
  }
}
