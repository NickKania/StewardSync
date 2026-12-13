import {
  Component,
  inject,
  OnInit,
  OnDestroy,
  signal,
  computed,
  effect,
  untracked,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { ActivatedRoute, Router } from "@angular/router";
import {
  FormBuilder,
  FormGroup,
  Validators,
  ReactiveFormsModule,
} from "@angular/forms";
import { ConvexService } from "@core/services/convex.service";
import { AuthService } from "@core/services/auth.service";
import { SelfReportDiscordCacheService } from "@core/services/self-report-discord-cache.service";
import { ToastService } from "@core/services/toast.service";
import { IS_LOCAL_TEST_MODE } from "@core/test-mode/test-mode.entry";
import { Penalty } from "@core/models/series.model";
import { getReportingWindow } from "@core/utils/reporting-window";
import {
  matchDraftIncidentSelfReports,
  type DraftSelfReportMatch,
} from "@core/utils/steward-draft-self-report";
import { getDiscordMessageId } from "@convex/lib/discordMessage";
import type { SelfReportLinkCandidate } from "@convex/lib/selfReportAnalysis";
import { getSelfReportDateRange, type SelfReportDateRange } from "@convex/lib/selfReportWindow";
import type { Id } from "@convex/_generated/dataModel";
import { CardComponent } from "@shared/components/card/card.component";
import { ButtonComponent } from "@shared/components/button/button.component";
import { BadgeComponent } from "@shared/components/badge/badge.component";
import { LoadingComponent } from "@shared/components/loading/loading.component";
import { SearchSelectComponent } from "@shared/components/search-select/search-select.component";
import { ToggleComponent } from "@shared/components/toggle/toggle.component";
import { SelectOption } from "@shared/components/select/select.component";

@Component({
  selector: "app-steward-incident-form",
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    CardComponent,
    ButtonComponent,
    BadgeComponent,
    LoadingComponent,
    SearchSelectComponent,
    ToggleComponent,
  ],
  template: `
    <div class="space-y-6">
      @if (loading()) {
        <app-loading text="Loading..." />
      } @else if (!isReportingOpen() && reportingStatusMessage()) {
        <div>
          <h1 class="text-2xl font-bold text-gray-900 dark:text-gray-100">
            Create Steward Incident
          </h1>
          <p class="text-gray-500 mt-1 dark:text-gray-400">
            File an incident report and submit review with penalty
            recommendation
          </p>
        </div>
        <app-card title="Reporting Unavailable">
          <div class="text-center py-8">
            <svg
              class="w-16 h-16 mx-auto text-yellow-500 mb-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
              ></path>
            </svg>
            <p class="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {{ reportingStatusMessage() }}
            </p>
          </div>
        </app-card>
      } @else {
        <div>
          <h1 class="text-2xl font-bold text-gray-900 dark:text-gray-100">
            Create Steward Incident
          </h1>
          <p class="text-gray-500 mt-1 dark:text-gray-400">
            File an incident report and submit review with penalty
            recommendation
          </p>
        </div>

        @if (reportingStatusMessage()) {
          <div class="mb-4 p-3 rounded-lg bg-info-bg border border-info-border">
            <p class="text-sm text-info-text flex items-center gap-2">
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                ></path>
              </svg>
              {{ reportingStatusMessage() }}
            </p>
          </div>
        }

        <div class="grid lg:grid-cols-3 gap-6">
          <div class="lg:col-span-2">
            <form [formGroup]="form" (ngSubmit)="onSubmit()">
              <app-card title="Incident Details" [overflowHidden]="false">
                <div class="space-y-4">
                  <div>
                    <label class="label">Series</label>
                    <select
                      formControlName="seriesId"
                      class="input"
                      [class.input-error]="
                        form.get('seriesId')?.invalid &&
                        form.get('seriesId')?.touched
                      "
                      (change)="onSeriesChange()"
                    >
                      <option value="">Select series</option>
                      @for (s of series(); track s._id) {
                        <option [value]="s._id">
                          {{ s.name }}
                        </option>
                      }
                    </select>
                  </div>
                  <div>
                    <app-search-select
                      formControlName="reportedDriverId"
                      label="Reported Driver"
                      [options]="driverOptions()"
                      [error]="
                        form.get('reportedDriverId')?.invalid &&
                        form.get('reportedDriverId')?.touched
                          ? 'Reported driver is required'
                          : ''
                      "
                      placeholder="Search drivers by name or number..."
                      [required]="true"
                    />
                  </div>

                  <div>
                    <label class="label">Event *</label>
                    <select
                      formControlName="eventId"
                      class="input"
                      [class.input-error]="
                        form.get('eventId')?.invalid &&
                        form.get('eventId')?.touched
                      "
                      (change)="onEventChange()"
                    >
                      <option value="">Select event</option>
                      @for (event of filteredEvents(); track event._id) {
                        <option [value]="event._id">
                          {{ event.trackName }} - Round {{ event.eventNumber }}
                        </option>
                      }
                    </select>
                    @if (
                      form.get("eventId")?.invalid &&
                      form.get("eventId")?.touched
                    ) {
                      <p class="mt-1 text-sm text-danger">Event is required</p>
                    }
                  </div>

                  <div>
                    <label class="label">Session *</label>
                    <select
                      formControlName="raceId"
                      class="input"
                      [class.input-error]="
                        form.get('raceId')?.invalid &&
                        form.get('raceId')?.touched
                      "
                      [disabled]="!form.get('eventId')?.value"
                    >
                      <option value="">Select session</option>
                      @for (race of races(); track race._id) {
                        <option [value]="race._id">
                          {{ getSessionName(race) }}
                        </option>
                      }
                    </select>
                    @if (
                      form.get("raceId")?.invalid && form.get("raceId")?.touched
                    ) {
                      <p class="mt-1 text-sm text-danger">Session is required</p>
                    }
                  </div>

                  <div>
                    <label class="label">Lap Number *</label>
                    <input
                      type="text"
                      formControlName="lap"
                      class="input"
                      [class.input-error]="
                        form.get('lap')?.invalid && form.get('lap')?.touched
                      "
                      placeholder="Enter the lap"
                      min="1"
                    />
                    @if (form.get("lap")?.invalid && form.get("lap")?.touched) {
                      <p class="mt-1 text-sm text-danger">Lap is required</p>
                    }
                  </div>

                  <div>
                    <label class="label">Turn Number *</label>
                    <input
                      type="text"
                      formControlName="turn"
                      class="input"
                      [class.input-error]="
                        form.get('turn')?.invalid && form.get('turn')?.touched
                      "
                      placeholder="Enter the turn"
                      min="1"
                    />
                    @if (
                      form.get("turn")?.invalid && form.get("turn")?.touched
                    ) {
                      <p class="mt-1 text-sm text-danger">Turn is required</p>
                    }
                  </div>

                  <div>
                    <label class="label">Incident Description *</label>
                    <textarea
                      formControlName="incidentDescription"
                      class="input min-h-[100px]"
                      [class.input-error]="
                        form.get('incidentDescription')?.invalid &&
                        form.get('incidentDescription')?.touched
                      "
                      placeholder="Describe the incident details..."
                      rows="4"
                    ></textarea>
                    @if (
                      form.get("incidentDescription")?.invalid &&
                      form.get("incidentDescription")?.touched
                    ) {
                      <p class="mt-1 text-sm text-danger">
                        Incident description is required (minimum 10 characters)
                      </p>
                    }
                  </div>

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
                  </div>

                  <div>
                    <label class="label">Recommended Penalty *</label>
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

                  <div>
                    <label class="label">At Fault Driver</label>
                    <select formControlName="atFaultDriverId" class="input">
                      <option value="">Select driver</option>
                      @if (selectedPenaltyAllowsNoDriver()) {
                        <option [value]="NO_DRIVER_OPTION_VALUE">
                          No Driver
                        </option>
                      }
                      @for (driver of drivers(); track driver._id) {
                        <option [value]="driver._id">
                          {{ driver.driverName
                          }}{{
                            driver.driverNumber === undefined
                              ? ""
                              : " (#" + driver.driverNumber + ")"
                          }}
                        </option>
                      }
                    </select>
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Pre-selected to reported driver, change if different
                    </p>
                  </div>

                  <div>
                    <div class="flex flex-wrap items-start justify-between gap-3">
                      <app-toggle
                        formControlName="isSelfReport"
                        label="Self Report"
                        hint="Driver self reported?"
                      />
                      @if (!localTestMode()) {
                        <app-button
                          type="button"
                          size="sm"
                          variant="secondary"
                          [loading]="selfReportChecking()"
                          [disabled]="!eventId() || selfReportChecking()"
                          (onClick)="refreshSelfReports()"
                        >
                          Refresh Self-Reports
                        </app-button>
                      }
                    </div>

                    @if (!localTestMode() && eventId()) {
                      @if (selfReportChecking()) {
                        <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
                          Checking Discord self-reports for this event...
                        </p>
                      } @else if (selfReportError()) {
                        <p class="mt-2 text-xs text-amber-800 dark:text-amber-300">
                          {{ selfReportError() }}
                        </p>
                      } @else {
                        @if (selectedSelfReportMatch(); as match) {
                        <section
                          aria-label="Auto-detected self-report"
                          class="mt-2 space-y-2 rounded-lg border border-primary-200 border-l-4 bg-primary-50 p-3 dark:border-primary-800 dark:bg-primary-900/20"
                        >
                          <div class="flex flex-wrap items-center justify-between gap-2">
                            <div class="flex flex-wrap items-center gap-2">
                              <app-badge variant="primary" size="sm">
                                Auto-detected self-report
                              </app-badge>
                              <app-badge
                                [variant]="match.score >= 0.7 ? 'success' : 'warning'"
                                size="sm"
                              >
                                {{ match.score | percent }} confidence
                              </app-badge>
                              @if (hasSafeDiscordUrl(match.candidate.messageUrl)) {
                                <a
                                  [href]="match.candidate.messageUrl"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  class="text-sm font-medium text-primary-800 underline underline-offset-2 dark:text-primary-200"
                                >
                                  Open Discord message
                                </a>
                              }
                            </div>
                            @if (selfReportCachedFetchedAt(); as fetchedAt) {
                              <span class="text-xs text-gray-500 dark:text-gray-400">
                                Cached {{ fetchedAt | date: "shortTime" }}
                              </span>
                            }
                          </div>

                          <p class="text-xs text-gray-700 dark:text-gray-300">
                            <span class="font-medium">Reporting Driver:</span>
                            {{ match.candidate.reportingDriver.name }}
                            @if (match.candidate.reportingDriver.carNumber !== undefined) {
                              #{{ match.candidate.reportingDriver.carNumber }}
                            }
                            · <span class="font-medium">Involved Parties:</span>
                            {{ match.candidate.reportedDriver.name }}
                            @if (match.candidate.reportedDriver.carNumber !== undefined) {
                              #{{ match.candidate.reportedDriver.carNumber }}
                            }
                            · Race
                            {{
                              match.candidate.raceMatch?.raceNumber ??
                                match.candidate.parsed.raceInfo.raceNumber ??
                                "unconfirmed"
                            }}
                            · Lap {{ match.candidate.parsed.lap || "unknown" }}
                            · Turn {{ match.candidate.parsed.turn || "unknown" }}
                          </p>

                          <p class="text-xs text-gray-600 dark:text-gray-400">
                            {{ match.reason }}
                          </p>

                          @if (
                            match.candidate.displayDescription ||
                            match.candidate.parsed.description
                          ) {
                            <blockquote
                              class="whitespace-pre-wrap break-words text-sm text-gray-700 dark:text-gray-300"
                            >
                              {{
                                match.candidate.displayDescription ||
                                  match.candidate.parsed.description
                              }}
                            </blockquote>
                          }

                          @if (draftSelfReportMatches().length > 1) {
                            <div class="flex flex-wrap items-center gap-2 pt-1">
                              <span class="text-xs text-gray-600 dark:text-gray-400">
                                Matching messages:
                              </span>
                              @for (
                                option of draftSelfReportMatches();
                                track option.candidate.candidateId;
                                let idx = $index
                              ) {
                                <button
                                  type="button"
                                  class="rounded border px-2 py-0.5 text-xs transition-colors"
                                  [class.border-primary-600]="
                                    option.candidate.candidateId ===
                                    match.candidate.candidateId
                                  "
                                  [class.bg-primary-600]="
                                    option.candidate.candidateId ===
                                    match.candidate.candidateId
                                  "
                                  [class.text-white]="
                                    option.candidate.candidateId ===
                                    match.candidate.candidateId
                                  "
                                  [class.border-gray-300]="
                                    option.candidate.candidateId !==
                                    match.candidate.candidateId
                                  "
                                  [class.dark:border-gray-600]="
                                    option.candidate.candidateId !==
                                    match.candidate.candidateId
                                  "
                                  (click)="
                                    selectSelfReportCandidate(
                                      option.candidate.candidateId
                                    )
                                  "
                                >
                                  #{{ idx + 1 }} (Lap
                                  {{ option.candidate.parsed.lap || "?" }}, T{{
                                    option.candidate.parsed.turn || "?"
                                  }})
                                </button>
                              }
                            </div>
                          }

                          <p class="text-xs text-gray-600 dark:text-gray-400">
                            @if (isSelfReportEnabled()) {
                              This Discord self-report will be linked when you submit.
                            } @else {
                              Self Report is off — this Discord message will not be linked.
                            }
                          </p>
                        </section>
                      } @else if (
                        reportedDriverId() &&
                        selfReportLoadedEventId() === eventId()
                      ) {
                        <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
                          No matching Discord self-report found for this driver.
                          @if (selfReportCachedFetchedAt(); as fetchedAt) {
                            (Cached {{ fetchedAt | date: "shortTime" }})
                          }
                        </p>
                      }
                      }
                    }
                  </div>

                  <div>
                    <app-toggle
                      formControlName="isAdjusted"
                      label="Adjusted"
                      hint="Incident description was adjusted?"
                    />
                  </div>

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

                  <div>
                    <label class="label">Video Timestamp</label>
                    <input
                      type="text"
                      formControlName="videoTimestamp"
                      class="input"
                      placeholder="e.g., 1:23:45 or Lap 15, T3 Entry"
                    />
                  </div>

                  <div>
                    <label class="label">Related Ticket Number</label>
                    <input
                      type="text"
                      formControlName="reportId"
                      class="input"
                      placeholder="e.g., ticket number"
                    />
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Optional: Related ticket number
                    </p>
                  </div>

                  <div>
                    <app-search-select
                      formControlName="secondStewardId"
                      label="Second Steward (Optional)"
                      [options]="stewardOptions()"
                      placeholder="Search stewards by name..."
                    />
                    <p class="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      Stewards involved as drivers in this incident are excluded
                      from the list
                    </p>
                  </div>
                </div>

                <div
                  card-footer
                  class="px-6 py-4 bg-gray-50 border-t border-gray-200 flex flex-col sm:flex-row justify-between gap-3 dark:bg-gray-800 dark:border-gray-700"
                >
                  <app-button
                    type="button"
                    variant="secondary"
                    (onClick)="cancel()"
                  >
                    Cancel
                  </app-button>
                  <div class="flex gap-3 items-center">
                    <label
                      class="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"
                    >
                      <input
                        type="checkbox"
                        formControlName="createAnother"
                        class="rounded border-gray-300 dark:border-gray-700"
                      />
                      Create another
                    </label>
                    <app-button
                      type="submit"
                      variant="primary"
                      [loading]="submitting()"
                      [disabled]="form.invalid"
                    >
                      Submit Incident
                    </app-button>
                  </div>
                </div>
              </app-card>
            </form>
          </div>

          <div class="space-y-6">
            <app-card title="Reporter Information">
              <dl class="space-y-4">
                <div>
                  <dt class="text-sm text-gray-500 dark:text-gray-400">
                    Reporter
                  </dt>
                  <div class="flex items-center gap-2">
                    <dd class="font-medium text-gray-900 dark:text-gray-100">
                      {{ currentUser()?.officialName || currentUser()?.name }}
                    </dd>
                    <app-badge variant="info" size="sm">Steward</app-badge>
                  </div>
                </div>
              </dl>
            </app-card>

            @if (selectedEvent()) {
              <app-card title="Event Information">
                <dl class="space-y-2 text-sm">
                  <div>
                    <dt class="text-gray-500 dark:text-gray-400">Track</dt>
                    <dd class="font-medium text-gray-900 dark:text-gray-100">
                      {{ selectedEvent()?.trackName }}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-gray-500 dark:text-gray-400">Series</dt>
                    <dd class="font-medium text-gray-900 dark:text-gray-100">
                      {{ selectedEvent()?.series.name }}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-gray-500 dark:text-gray-400">Round</dt>
                    <dd class="font-medium text-gray-900 dark:text-gray-100">
                      Round {{ selectedEvent()?.eventNumber }}
                    </dd>
                  </div>
                </dl>
              </app-card>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class StewardIncidentFormComponent implements OnInit, OnDestroy {
  readonly NO_DRIVER_OPTION_VALUE = "__NO_DRIVER__";
  private fb = inject(FormBuilder);
  private convex = inject(ConvexService);
  private authService = inject(AuthService);
  private discordCache = inject(SelfReportDiscordCacheService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private toast = inject(ToastService);

  form: FormGroup;

  drivers = signal<any[]>([]);
  events = signal<any[]>([]);
  races = signal<any[]>([]);
  stewards = signal<any[]>([]);
  series = signal<any[]>([]);
  availablePenalties = signal<Penalty[]>([]);
  selectedRecommendedPenaltyId = signal<string>("");
  loading = signal(true);
  submitting = signal(false);
  secondStewardId = signal<string>("");
  eventId = signal<string>("");
  raceId = signal<string>("");
  reportedDriverId = signal<string>("");
  lap = signal<string>("");
  turn = signal<string>("");
  incidentDescription = signal<string>("");
  isSelfReportEnabled = signal<boolean>(false);
  localTestMode = signal(false);
  selfReportCandidates = signal<SelfReportLinkCandidate[]>([]);
  selfReportLoadedEventId = signal<string | null>(null);
  selfReportChecking = signal(false);
  selfReportError = signal("");
  selfReportCachedFetchedAt = signal<number | null>(null);
  selectedSelfReportCandidateId = signal<string | null>(null);
  eventWithSeries = signal<any>(null);
  selectedSeriesId = signal<string>("");
  sourceReportId = signal<string | null>(null);
  sourceReportNumber = signal<number | null>(null);
  sourceReport = signal<any>(null);
  prefillApplied = signal(false);
  pendingPenaltyEventId = signal<string | null>(null);
  private selfReportManuallyToggled = false;
  private selfReportAutoEnabled = false;
  private selfReportScanToken = 0;
  private destroyed = false;

  driverOptions = computed(() => {
    return this.drivers().map((driver) => ({
      value: driver._id,
      label:
        (driver.driverNumber === undefined
          ? ""
          : "#" + driver.driverNumber + " - ") + driver.driverName,
    }));
  });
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

  filteredEvents = computed(() => {
    const selectedSeriesId = this.selectedSeriesId();
    if (!selectedSeriesId) {
      return [];
    }
    const filtered = this.events().filter((event) => {
      const match = String(event.seriesId) === String(selectedSeriesId);
      return match;
    });
    return filtered;
  });

  currentUser = computed(() => this.authService.user());
  selectedEvent = computed(() => {
    const eventId = this.eventId();
    return this.events().find((e) => e._id === eventId);
  });

  selectedEventDateRange = computed<SelfReportDateRange | null>(() => {
    const event = this.selectedEvent();
    if (!event || typeof event.eventDate !== "number") return null;
    const seriesEvents = this.events().filter(
      (entry) => String(entry.seriesId) === String(event.seriesId),
    );
    return getSelfReportDateRange(event.eventDate, seriesEvents);
  });

  draftSelfReportMatches = computed<DraftSelfReportMatch[]>(() => {
    const eventId = this.eventId();
    const reportedDriverId = this.reportedDriverId();
    if (!eventId || !reportedDriverId || this.selfReportLoadedEventId() !== eventId) {
      return [];
    }
    const event = this.selectedEvent();
    const race = this.races().find((entry) => String(entry._id) === String(this.raceId()));
    const driver = this.drivers().find(
      (entry) => String(entry._id) === String(reportedDriverId),
    );
    return matchDraftIncidentSelfReports(this.selfReportCandidates(), {
      seriesId: String(this.selectedSeriesId() || event?.seriesId || ""),
      eventId,
      trackName: event?.trackName || "",
      raceId: this.raceId(),
      raceNumber: typeof race?.raceNumber === "number" ? race.raceNumber : null,
      reportedDriverId,
      reportedDriverName: driver?.driverName ?? null,
      reportedDriverNumber:
        typeof driver?.driverNumber === "number" ? driver.driverNumber : null,
      lap: this.lap(),
      turn: this.turn(),
      description: this.incidentDescription(),
    });
  });

  selectedSelfReportMatch = computed<DraftSelfReportMatch | null>(() => {
    const matches = this.draftSelfReportMatches();
    if (!matches.length) return null;
    const selectedId = this.selectedSelfReportCandidateId();
    return (
      matches.find((entry) => entry.candidate.candidateId === selectedId) ??
      matches[0]
    );
  });

  availableStewards = computed(() => {
    const currentUserId = this.authService.getUserId();
    if (!currentUserId) return this.stewards();

    return this.stewards().filter(
      (s) => String(s._id) !== String(currentUserId),
    );
  });

  stewardOptions = computed(() => {
    const currentUserId = this.authService.getUserId();
    const reportedDriverId = this.form.get("reportedDriverId")?.value;

    // Get the reported driver to check their userId
    const reportedDriver = reportedDriverId
      ? this.drivers().find((d) => d._id === reportedDriverId)
      : null;

    return [
      { value: "", label: "Reviewing alone" },
      ...this.stewards()
        .filter((steward) => {
          // Exclude current user
          if (String(steward._id) === String(currentUserId)) return false;

          // Exclude if steward is the reported driver
          if (
            reportedDriver?.userId &&
            String(steward._id) === String(reportedDriver.userId)
          ) {
            return false;
          }

          return true;
        })
        .map((steward) => ({
          value: steward._id,
          label: `${steward.officialName || steward.name} (${steward.role?.name || "Unknown"})`,
        })),
    ];
  });

  isReportingOpen = computed(() => {
    const event = this.eventWithSeries();
    if (!event || !event.series) {
      return true;
    }

    const series = event.series;

    if (series.isReportingLocked === true) {
      return false;
    }

    if (!series.reportingOpenTime || !series.reportingCloseDuration) {
      return true;
    }

    const { openTime } = getReportingWindow(
      event.eventDate,
      series.reportingOpenTime,
      series.reportingCloseDuration,
    );
    const now = new Date();

    return now >= openTime;
  });

  reportingStatusMessage = computed(() => {
    const event = this.eventWithSeries();
    if (!event || !event.series) {
      return "";
    }

    const series = event.series;

    if (series.isReportingLocked === true) {
      return "Reports have been locked for this series";
    }

    if (!series.reportingOpenTime || !series.reportingCloseDuration) {
      return "";
    }

    const { openTime } = getReportingWindow(
      event.eventDate,
      series.reportingOpenTime,
      series.reportingCloseDuration,
    );
    const now = new Date();

    if (now < openTime) {
      return `Reporting opens at ${openTime.toLocaleString()}`;
    }
    return "";
  });

  private unsubscribes: (() => void)[] = [];

  constructor() {
    this.form = this.fb.group({
      seriesId: [""],
      reportedDriverId: ["", Validators.required],
      eventId: ["", Validators.required],
      raceId: ["", Validators.required],
      lap: ["", [Validators.required]],
      turn: ["", [Validators.required]],
      incidentDescription: [
        "",
        [Validators.required, Validators.minLength(10)],
      ],
      reviewNotes: [""],
      recommendedPenalty: ["", Validators.required],
      atFaultDriverId: [""],
      videoTimestamp: [""],
      secondStewardId: [""],
      isSelfReport: [false],
      isAdjusted: [false],
      candidateForStandardization: [false],
      adjustedReason: [""],
      reportId: [""],
      createAnother: [false],
    });

    if (IS_LOCAL_TEST_MODE) {
      void this.convex
        .query(this.convex.api.testMode.getStatus, {})
        .then(({ enabled }) => {
          if (!this.destroyed) this.localTestMode.set(enabled);
        })
        .catch((error: unknown) =>
          console.warn("Unable to check Local Test Mode status", error),
        );
    }

    effect(
      () => {
        const eventId = this.eventId();
        const dateRange = this.selectedEventDateRange();
        const session = this.discordCache.session();
        const localTest = this.localTestMode();
        untracked(() => {
          if (!eventId || !dateRange || !session || localTest) {
            this.selfReportScanToken++;
            this.selfReportCandidates.set([]);
            this.selfReportLoadedEventId.set(null);
            this.selfReportChecking.set(false);
            this.selfReportError.set("");
            this.selfReportCachedFetchedAt.set(null);
            this.selectedSelfReportCandidateId.set(null);
            return;
          }
          if (this.selfReportLoadedEventId() !== eventId) {
            void this.loadSelfReportsForEvent(
              eventId as Id<"events">,
              dateRange,
              session,
              false,
            );
          }
        });
      },
      { allowSignalWrites: true },
    );

    effect(
      () => {
        const matches = this.draftSelfReportMatches();
        untracked(() => {
          if (this.selfReportManuallyToggled) return;
          const control = this.form.get("isSelfReport");
          if (!control) return;
          const hasStrongMatch = Boolean(
            matches[0] && matches[0].score >= 0.7 && matches[0].autoLinkEligible,
          );
          if (hasStrongMatch && !control.value) {
            control.setValue(true, { emitEvent: false });
            this.isSelfReportEnabled.set(true);
            this.selfReportAutoEnabled = true;
          } else if (!hasStrongMatch && this.selfReportAutoEnabled && control.value) {
            control.setValue(false, { emitEvent: false });
            this.isSelfReportEnabled.set(false);
            this.selfReportAutoEnabled = false;
          }
        });
      },
      { allowSignalWrites: true },
    );
  }

  ngOnInit(): void {
    this.loadData();
    this.loadSavedSteward();
    this.loadSavedCreateAnother();
    this.loadSourceReportFromQuery();

    this.form.get("seriesId")?.valueChanges.subscribe((value) => {
      this.onSeriesChange();
      this.saveSeriesSelection(value);
    });

    this.form.get("secondStewardId")?.valueChanges.subscribe((value) => {
      this.secondStewardId.set(value);
      this.saveStewardSelection(value);
    });

    this.form
      .get("recommendedPenalty")
      ?.valueChanges.subscribe((penaltyId: string) => {
        this.onRecommendedPenaltyChange(penaltyId);
      });

    this.form.get("eventId")?.valueChanges.subscribe((value) => {
      this.eventId.set(value);
      this.saveEventSelection(value);
    });

    this.form.get("raceId")?.valueChanges.subscribe((value) => {
      this.raceId.set(value);
      this.saveRaceSelection(value);
    });

    this.form.get("createAnother")?.valueChanges.subscribe((value) => {
      localStorage.setItem("createAnother", value.toString());
      if (!value) {
        // Clear saved series, event and race when createAnother is unchecked
        localStorage.removeItem("stewardFormSeriesId");
        localStorage.removeItem("selectedEventId");
        localStorage.removeItem("selectedRaceId");
        // Stop reusing source report when createAnother is unchecked
        localStorage.removeItem("sourceReportId");
        localStorage.removeItem("sourceReportNumber");
        this.sourceReportId.set(null);
        this.sourceReportNumber.set(null);
        this.sourceReport.set(null);
        this.prefillApplied.set(false);
      } else {
        // Persist source report for subsequent incidents
        const currentSourceId = this.sourceReportId();
        const currentSourceNumber = this.sourceReportNumber();
        if (currentSourceId) {
          localStorage.setItem("sourceReportId", currentSourceId);
          if (typeof currentSourceNumber === "number") {
            localStorage.setItem(
              "sourceReportNumber",
              currentSourceNumber.toString(),
            );
          }
        }
      }
    });

    // Pre-select atFaultDriverId when reportedDriverId changes
    this.form.get("reportedDriverId")?.valueChanges.subscribe((value) => {
      this.reportedDriverId.set(value || "");
      this.selectedSelfReportCandidateId.set(null);
      this.selfReportManuallyToggled = false;
      if (this.selfReportAutoEnabled) {
        this.form.get("isSelfReport")?.setValue(false, { emitEvent: false });
        this.isSelfReportEnabled.set(false);
        this.selfReportAutoEnabled = false;
      }
      const atFaultDriverControl = this.form.get("atFaultDriverId");
      if (atFaultDriverControl && atFaultDriverControl.pristine) {
        atFaultDriverControl.setValue(value);
      }
    });

    this.form.get("lap")?.valueChanges.subscribe((value) => {
      this.lap.set(String(value ?? ""));
    });

    this.form.get("turn")?.valueChanges.subscribe((value) => {
      this.turn.set(String(value ?? ""));
    });

    this.form.get("incidentDescription")?.valueChanges.subscribe((value) => {
      this.incidentDescription.set(String(value ?? ""));
    });

    this.form.get("isSelfReport")?.valueChanges.subscribe((value) => {
      this.isSelfReportEnabled.set(Boolean(value));
      this.selfReportManuallyToggled = true;
      this.selfReportAutoEnabled = false;
    });

    this.form
      .get("candidateForStandardization")
      ?.valueChanges.subscribe((candidate: boolean) => {
        this.updateReviewNotesValidation(candidate);
      });
  }

  hasSafeDiscordUrl(url: string | undefined): boolean {
    return !!url && !!getDiscordMessageId(url);
  }

  selectSelfReportCandidate(candidateId: string): void {
    this.selectedSelfReportCandidateId.set(candidateId);
  }

  async refreshSelfReports(): Promise<void> {
    const eventId = this.eventId();
    const dateRange = this.selectedEventDateRange();
    const session = this.discordCache.session();
    if (!eventId || !dateRange || !session || this.localTestMode() || this.selfReportChecking()) {
      return;
    }
    await this.loadSelfReportsForEvent(
      eventId as Id<"events">,
      dateRange,
      session,
      true,
    );
  }

  private async loadSelfReportsForEvent(
    eventId: Id<"events">,
    dateRange: SelfReportDateRange,
    session: ReturnType<SelfReportDiscordCacheService["session"]>,
    forceRefresh: boolean,
  ): Promise<void> {
    const token = ++this.selfReportScanToken;
    const isCurrent = () =>
      !this.destroyed &&
      token === this.selfReportScanToken &&
      this.eventId() === eventId;

    this.selfReportChecking.set(true);
    this.selfReportError.set("");
    const cached = forceRefresh ? undefined : this.discordCache.get(eventId, dateRange);
    this.selfReportCachedFetchedAt.set(cached?.fetchedAt ?? null);

    try {
      const discordAccessToken = this.authService.requireDiscordAccessToken();
      const api = this.convex.api.selfReportLinking;
      const summary = cached
        ? await this.convex.action(api.analyzeSelfReportMessages, {
            eventId,
            discordAccessToken,
            messages: cached.messages,
            truncated: cached.truncated,
            useAI: false,
          })
        : await this.convex.action(api.processSelfReportsForEvent, {
            eventId,
            discordAccessToken,
            includeMessages: true,
            useAI: false,
          });

      if (!cached && summary.fetchedChannelBatch) {
        this.discordCache.store(session, eventId, summary.fetchedChannelBatch);
      }
      if (!isCurrent()) return;
      this.selfReportCandidates.set(summary.candidates);
      this.selfReportLoadedEventId.set(eventId);
    } catch (error) {
      if (!isCurrent()) return;
      const message =
        error instanceof Error ? error.message : "Unable to check Discord self-reports";
      this.selfReportError.set(message);
    } finally {
      if (isCurrent()) this.selfReportChecking.set(false);
    }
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

  ngOnDestroy(): void {
    this.destroyed = true;
    this.unsubscribes.forEach((unsub) => unsub());
  }

  private async loadData(): Promise<void> {
    const seriesQuery = this.convex.createReactiveQuery(
      this.convex.api.series.listActive,
      {},
      (data) => {
        this.series.set(data);
      }
    );
    this.unsubscribes.push(seriesQuery.unsubscribe);

    const eventsQuery = this.convex.createReactiveQuery(
      this.convex.api.events.list,
      {},
      (data) => {
        this.events.set(data);
        this.tryPrefillFromSourceReport();
        this.tryLoadPendingPenalties();
      }
    );
    this.unsubscribes.push(eventsQuery.unsubscribe);

    this.loadStewards();
    this.loadSavedSeries();
    this.loading.set(false);
  }

  private loadSourceReportFromQuery(): void {
    const sourceReportId =
      this.route.snapshot.queryParamMap.get("sourceReportId");
    if (!sourceReportId) {
      this.loadSavedSourceReport();
      return;
    }

    const priorSourceId = this.sourceReportId();
    this.sourceReportId.set(sourceReportId);
    if (priorSourceId !== sourceReportId) {
      this.prefillApplied.set(false);
      this.sourceReportNumber.set(null);
      this.sourceReport.set(null);
    }
    this.loadSourceReportNumber(sourceReportId);

    if (this.form.get("createAnother")?.value) {
      localStorage.setItem("sourceReportId", sourceReportId);
    }
  }

  private loadSavedSourceReport(): void {
    if (!this.form.get("createAnother")?.value) {
      return;
    }

    const savedSourceId = localStorage.getItem("sourceReportId");
    if (!savedSourceId) {
      return;
    }

    this.sourceReportId.set(savedSourceId);
    const savedSourceNumber = localStorage.getItem("sourceReportNumber");
    if (savedSourceNumber) {
      const parsed = Number(savedSourceNumber);
      if (!Number.isNaN(parsed)) {
        this.sourceReportNumber.set(parsed);
      }
    }
    this.loadSourceReportNumber(savedSourceId);
  }

  private async loadSourceReportNumber(reportId: string): Promise<void> {
    try {
      const report = await this.convex.query(this.convex.api.reports.getById, {
        reportId: reportId as any,
      });
      if (report) {
        this.sourceReport.set(report);
        await this.tryPrefillFromSourceReport();
      }
      if (typeof report?.reportId === "number") {
        this.sourceReportNumber.set(report.reportId);
        if (this.form.get("createAnother")?.value) {
          localStorage.setItem(
            "sourceReportNumber",
            report.reportId.toString(),
          );
        }
      }
    } catch (error) {
      console.error("Failed to load source report ticket number:", error);
      localStorage.removeItem("sourceReportId");
      localStorage.removeItem("sourceReportNumber");
      this.sourceReportId.set(null);
      this.sourceReportNumber.set(null);
      this.sourceReport.set(null);
      this.prefillApplied.set(false);
      this.toast.warning(
        "Could not load source report. The reference has been cleared.",
      );
    }
  }

  private async prefillFromSourceReport(report: any): Promise<void> {
    if (!report) {
      return;
    }

    const seriesId = report.event?.seriesId || report.event?.series?._id;
    const eventId = report.eventId || report.event?._id;
    const raceId = report.raceId || report.race?._id;
    const lap = report.lap ?? "";
    const turn = report.turn ?? "";

    const seriesControl = this.form.get("seriesId");
    const eventControl = this.form.get("eventId");
    const raceControl = this.form.get("raceId");
    const lapControl = this.form.get("lap");
    const turnControl = this.form.get("turn");

    if (seriesId && seriesControl?.pristine) {
      seriesControl.setValue(seriesId, { emitEvent: false });
      this.selectedSeriesId.set(seriesId);
      await this.onSeriesChange();
    }

    if (eventId && eventControl?.pristine) {
      eventControl.setValue(eventId, { emitEvent: false });
      this.eventId.set(eventId);
      await this.onEventChange();
    }

    if (raceId && raceControl?.pristine) {
      raceControl.setValue(raceId, { emitEvent: false });
      this.raceId.set(raceId);
    }

    if (lapControl?.pristine && lap !== "") {
      lapControl.setValue(lap);
    }

    if (turnControl?.pristine && turn !== "") {
      turnControl.setValue(turn);
    }
  }

  private async tryPrefillFromSourceReport(): Promise<void> {
    if (this.prefillApplied()) {
      return;
    }

    const report = this.sourceReport();
    if (!report) {
      return;
    }

    if (this.events().length === 0) {
      return;
    }

    await this.prefillFromSourceReport(report);
    this.prefillApplied.set(true);
  }

  private tryLoadPendingPenalties(): void {
    const pendingEventId = this.pendingPenaltyEventId();
    if (!pendingEventId) {
      return;
    }

    const event = this.events().find((e) => e._id === pendingEventId);
    if (event?.seriesId) {
      this.loadPenalties(pendingEventId);
      this.pendingPenaltyEventId.set(null);
    }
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
    if (savedStewardId) {
      this.form.patchValue({ secondStewardId: savedStewardId });
      this.secondStewardId.set(savedStewardId);
    } else {
      // Default to "Reviewing alone" (empty string)
      this.form.patchValue({ secondStewardId: "" });
      this.secondStewardId.set("");
    }
  }

  private loadSavedCreateAnother(): void {
    const savedCreateAnother = localStorage.getItem("createAnother");
    if (savedCreateAnother === "true") {
      this.form.patchValue({ createAnother: true });

      // Load saved event and race
      const savedEventId = localStorage.getItem("selectedEventId");
      const savedRaceId = localStorage.getItem("selectedRaceId");

      if (savedEventId) {
        this.form.patchValue({ eventId: savedEventId });
        this.eventId.set(savedEventId);
        this.loadRaces(savedEventId);
        this.pendingPenaltyEventId.set(savedEventId);
      }

      if (savedRaceId) {
        this.form.patchValue({ raceId: savedRaceId });
        this.raceId.set(savedRaceId);
      }
    }
  }

  private loadSavedSeries(): void {
    const savedSeriesId = localStorage.getItem("stewardFormSeriesId");
    if (savedSeriesId) {
      this.form.patchValue({ seriesId: savedSeriesId });
      this.selectedSeriesId.set(savedSeriesId);
      this.loadDriversBySeries(savedSeriesId);
    }
  }

  private saveEventSelection(eventId: string): void {
    if (eventId && this.form.get("createAnother")?.value) {
      localStorage.setItem("selectedEventId", eventId);
    } else if (!this.form.get("createAnother")?.value) {
      localStorage.removeItem("selectedEventId");
    }
  }

  private saveRaceSelection(raceId: string): void {
    if (raceId && this.form.get("createAnother")?.value) {
      localStorage.setItem("selectedRaceId", raceId);
    } else if (!this.form.get("createAnother")?.value) {
      localStorage.removeItem("selectedRaceId");
    }
  }

  private saveStewardSelection(stewardId: string): void {
    const reportedDriverId = this.form.get("reportedDriverId")?.value;
    const currentUserId = this.authService.getUserId();

    console.log(
      "[DEBUG STEWARD FORM] saveStewardSelection called with stewardId:",
      stewardId,
    );
    console.log("[DEBUG STEWARD FORM] Current userId:", currentUserId);

    if (!stewardId) {
      console.log(
        "[DEBUG STEWARD FORM] No stewardId provided, clearing saved value",
      );
      localStorage.removeItem("selectedSecondSteward");
      return;
    }

    if (!currentUserId) {
      console.log(
        "[DEBUG STEWARD FORM] No current user available, cannot validate conflict",
      );
      localStorage.setItem("selectedSecondSteward", stewardId);
      return;
    }

    const reportedDriver = reportedDriverId
      ? this.drivers().find((d) => d._id === reportedDriverId)
      : null;
    const reportedDriverUserId = reportedDriver?.userId;

    console.log("[DEBUG STEWARD FORM] Reported driver:", reportedDriver);
    console.log(
      "[DEBUG STEWARD FORM] Reported driver user ID:",
      reportedDriverUserId,
    );

    if (String(stewardId) === String(reportedDriverUserId)) {
      console.log(
        "[DEBUG STEWARD FORM] BLOCKING save - steward is reported driver",
      );
      localStorage.setItem("selectedSecondSteward", stewardId);
      return;
    }

    // Check if steward is current user (user shouldn't review their own review)
    if (String(stewardId) === String(currentUserId)) {
      console.log(
        "[DEBUG STEWARD FORM] BLOCKING save - steward is current user, user cannot review their own review",
      );
      localStorage.removeItem("selectedSecondSteward");
      return;
    }

    console.log("[DEBUG STEWARD FORM] Saving steward selection:", stewardId);
    localStorage.setItem("selectedSecondSteward", stewardId);
  }

  async onSeriesChange(): Promise<void> {
    const seriesId = this.form.get("seriesId")?.value;
    this.selectedSeriesId.set(seriesId);
    this.form.get("reportedDriverId")?.setValue("");
    this.form.get("eventId")?.setValue("");
    this.form.get("raceId")?.setValue("");
    this.form.get("recommendedPenalty")?.setValue("");

    if (seriesId) {
      await this.loadDriversBySeries(seriesId);
    } else {
      this.drivers.set([]);
      this.races.set([]);
      this.availablePenalties.set([]);
      this.eventWithSeries.set(null);
    }
  }

  private async loadDriversBySeries(seriesId: string): Promise<void> {
    try {
      const drivers = await this.convex.query(
        this.convex.api.drivers.getByChampionship,
        {
          championshipId: seriesId as any,
        },
      );
      this.drivers.set(drivers || []);
    } catch (error) {
      console.error("Failed to load drivers by series:", error);
      this.drivers.set([]);
    }
  }

  private saveSeriesSelection(seriesId: string): void {
    if (seriesId && this.form.get("createAnother")?.value) {
      localStorage.setItem("stewardFormSeriesId", seriesId);
    } else if (!this.form.get("createAnother")?.value) {
      localStorage.removeItem("stewardFormSeriesId");
    }
  }

  async onEventChange(): Promise<void> {
    const eventId = this.form.get("eventId")?.value;
    this.form.get("raceId")?.setValue("");
    this.form.get("recommendedPenalty")?.setValue("");

    if (eventId) {
      const event = this.events().find((e) => e._id === eventId);
      if (event?.seriesId) {
        this.selectedSeriesId.set(event.seriesId);
        const seriesControl = this.form.get("seriesId");
        if (seriesControl?.value !== event.seriesId) {
          seriesControl?.setValue(event.seriesId, { emitEvent: false });
        }
        await this.loadDriversBySeries(event.seriesId);
      }
      await this.loadRaces(eventId);
      await this.loadPenalties(eventId);
      await this.loadEventDetails(eventId);
    } else {
      this.races.set([]);
      this.availablePenalties.set([]);
      this.eventWithSeries.set(null);
    }
  }

  private async loadRaces(eventId: string): Promise<void> {
    try {
      const races = await this.convex.query(this.convex.api.races.getByEvent, {
        eventId: eventId as any,
      });
      this.races.set(races || []);
    } catch (error) {
      console.error("Failed to load races:", error);
    }
  }

  private async loadPenalties(eventId: string): Promise<void> {
    try {
      const event = this.events().find((e) => e._id === eventId);
      if (event?.seriesId) {
        const penalties = await this.convex.query(
          this.convex.api.penalties.getBySeries,
          { seriesId: event.seriesId as any },
        );
        this.availablePenalties.set(penalties || []);
        this.enforceAtFaultDriverSelection();
      }
    } catch (error) {
      console.error("Failed to load penalties:", error);
    }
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

    const reportedDriverId = this.form.get("reportedDriverId")?.value;
    atFaultDriverControl.setValue(reportedDriverId || "");
  }

  private async loadEventDetails(eventId: string): Promise<void> {
    try {
      const event = await this.convex.query(this.convex.api.events.getById, {
        eventId: eventId as any,
      });
      if (event && event.seriesId) {
        const series = await this.convex.query(this.convex.api.series.getById, {
          id: event.seriesId,
        });
        this.eventWithSeries.set({ ...event, series });
      } else {
        this.eventWithSeries.set(event);
      }
    } catch (error) {
      console.error("Failed to load event details:", error);
    }
  }

  async onSubmit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    this.submitting.set(true);

    try {
      const sourceReportId = this.sourceReportId();
      if (sourceReportId && typeof this.sourceReportNumber() !== "number") {
        await this.loadSourceReportNumber(sourceReportId);
      }

      const userId = this.authService.getUserId();
      if (!userId) {
        throw new Error("Not authenticated");
      }

      const formValue = this.form.value;
      const isNoDriverAtFault =
        formValue.atFaultDriverId === this.NO_DRIVER_OPTION_VALUE;
      const lap = String(formValue.lap ?? "").trim();
      const turn = String(formValue.turn ?? "").trim();
      const ticketNumberInput = String(formValue.reportId ?? "").trim();
      let reportNumber: number | undefined;

      if (ticketNumberInput) {
        const parsedTicketNumber = Number(ticketNumberInput);
        if (!Number.isInteger(parsedTicketNumber) || parsedTicketNumber <= 0) {
          this.toast.error(
            "Ticket number must be a positive whole number when provided",
          );
          return;
        }
        reportNumber = parsedTicketNumber;
      }

      const matchedSelfReport = formValue.isSelfReport
        ? this.selectedSelfReportMatch()
        : null;

      const result = await this.convex.mutation(
        this.convex.api.reports.createBySteward,
        {
          reportingUserId: userId,
          reportedDriverId: formValue.reportedDriverId as any,
          eventId: formValue.eventId,
          raceId: formValue.raceId,
          lap,
          turn,
          description: formValue.incidentDescription,
          incidentDescription: formValue.incidentDescription,
          reviewNotes: formValue.reviewNotes || "",
          recommendedPenalty: formValue.recommendedPenalty,
          atFaultDriverId: isNoDriverAtFault
            ? undefined
            : formValue.atFaultDriverId || undefined,
          isNoDriverAtFault,
          videoTimestamp: formValue.videoTimestamp || "",
          secondStewardId: formValue.secondStewardId || undefined,
          isSelfReport: formValue.isSelfReport || false,
          isAdjusted: formValue.isAdjusted || false,
          candidateForStandardization:
            formValue.candidateForStandardization || false,
          adjustedReason:
            formValue.isAdjusted && formValue.adjustedReason
              ? formValue.adjustedReason
              : undefined,
          reportNumber,
        },
      );

      if (!result.success) {
        this.toast.error(result.error);
        this.submitting.set(false);
        return;
      }

      if (matchedSelfReport && result.data) {
        try {
          await this.convex.action(
            this.convex.api.selfReportLinking.linkSelfReportToReport,
            {
              discordAccessToken: this.authService.requireDiscordAccessToken(),
              reportId: result.data,
              expectedReportedDriverId: formValue.reportedDriverId as Id<"drivers">,
              expectedEventId: formValue.eventId as Id<"events">,
              expectedRaceId: formValue.raceId as Id<"races">,
              messageId: matchedSelfReport.candidate.messageId,
              messageUrl: matchedSelfReport.candidate.messageUrl,
              candidateId: matchedSelfReport.candidate.candidateId,
              confidence: matchedSelfReport.score,
              reason: matchedSelfReport.reason,
              snippet:
                matchedSelfReport.candidate.displayDescription ??
                matchedSelfReport.candidate.parsed.description,
            },
          );
          this.selfReportCandidates.update((candidates) =>
            candidates.map((candidate) =>
              candidate.candidateId === matchedSelfReport.candidate.candidateId
                ? { ...candidate, linked: true }
                : candidate,
            ),
          );
        } catch (linkError) {
          console.warn(
            "Incident created, but failed to link Discord self-report:",
            linkError,
          );
          this.toast.warning(
            "Incident created, but the Discord self-report could not be linked automatically.",
          );
        }
      }

      this.toast.success("Incident created successfully");
      if (this.form.get("createAnother")?.value) {
        this.resetForAnother();
      } else {
        this.router.navigate(["/reports", "my"]);
      }
    } catch (error: any) {
      this.toast.error(error.message || "Failed to create incident");
    } finally {
      this.submitting.set(false);
    }
  }

  cancel(): void {
    this.router.navigate(["/reviews", "queue"]);
  }

  private resetForAnother(): void {
    const seriesId = this.form.get("seriesId")?.value || "";
    const eventId = this.form.get("eventId")?.value || "";
    const raceId = this.form.get("raceId")?.value || "";
    const secondStewardId = this.form.get("secondStewardId")?.value || "";

    this.form.reset({
      seriesId,
      reportedDriverId: "",
      eventId,
      raceId,
      lap: "",
      turn: "",
      incidentDescription: "",
      reviewNotes: "",
      recommendedPenalty: "",
      atFaultDriverId: "",
      videoTimestamp: "",
      secondStewardId,
      isSelfReport: false,
      isAdjusted: false,
      candidateForStandardization: false,
      adjustedReason: "",
      reportId: "",
      createAnother: true,
    });

    this.reportedDriverId.set("");
    this.lap.set("");
    this.turn.set("");
    this.incidentDescription.set("");
    this.isSelfReportEnabled.set(false);
    this.selectedSelfReportCandidateId.set(null);
    this.selfReportManuallyToggled = false;
    this.selfReportAutoEnabled = false;

    this.form.markAsPristine();
    this.form.markAsUntouched();
  }

  getSessionName(race: { sessionName?: string; raceNumber?: number }): string {
    if (race?.sessionName?.trim()) return race.sessionName.trim();
    if (typeof race?.raceNumber === "number") return `Race ${race.raceNumber}`;
    return "Session";
  }
}
