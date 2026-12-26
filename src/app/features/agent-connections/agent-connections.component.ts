import { CommonModule } from "@angular/common";
import { Component, computed, effect, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import {
  AGENT_ROLES, AGENT_SCOPE_DEFINITIONS, isRoleAtLeast, type AgentReadScope, type AgentRole,
} from "@convex/lib/agentTokens";
import { appRuntimeConfig } from "@core/config/runtime-config";
import { AuthService } from "@core/services/auth.service";
import { ConvexService } from "@core/services/convex.service";
import { ToastService } from "@core/services/toast.service";
import {
  buildClaudeCodeCommand, buildStdioBridgeConfigSnippet,
  buildStreamableHttpConfigSnippet, deriveMcpEndpointUrl,
} from "@core/utils/mcp-url";
import { BadgeComponent } from "@shared/components/badge/badge.component";
import { ButtonComponent } from "@shared/components/button/button.component";
import { CardComponent } from "@shared/components/card/card.component";
import { LoadingComponent } from "@shared/components/loading/loading.component";
import { ModalComponent } from "@shared/components/modal/modal.component";
import { DateFormatPipe } from "@shared/pipes/date-format.pipe";
import { AgentAccessControlsComponent } from "./agent-access-controls.component";

type AgentToken = FunctionReturnType<typeof api.agentTokens.list>[number];

@Component({
  selector: "app-agent-connections",
  standalone: true,
  imports: [CommonModule, FormsModule, BadgeComponent, ButtonComponent, CardComponent,
    LoadingComponent, ModalComponent, DateFormatPipe, AgentAccessControlsComponent],
  template: `
    <div class="space-y-6 text-sm text-gray-900 dark:text-gray-100">
      <header class="flex flex-wrap items-center justify-between gap-4">
        <div class="max-w-2xl">
          <div class="flex flex-wrap items-center gap-3">
            <h1 class="text-2xl font-bold">Agent Connections (MCP)</h1>
            <app-badge variant="info">Phase 1 · Read-Only</app-badge>
          </div>
          <p class="mt-2 text-gray-600 dark:text-gray-400">
            Connect agents via MCP to read series, events, drivers, reports, reviews and statistics.
            Agents cannot change data or issue rulings.
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <app-button [disabled]="!verified() || !!list()?.error()" (onClick)="openCreate()">Create Agent Token</app-button>
          @if (verified() && queryHasActiveTokens()) {
            <app-button variant="danger" [disabled]="busy()" (onClick)="revokeAll()">Revoke My Tokens</app-button>
          }
        </div>
      </header>

      @if (!verified() || list()?.error()) {
        <p role="status" class="rounded-lg bg-amber-50 p-4 text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          @if (list()?.error()) { Unable to load agent tokens. }
          Managing MCP tokens requires a verified Discord or local test-mode session.
          Sign in again to continue.
        </p>
      }

      <app-card title="Endpoint & Quick Connect">
        <div class="py-1">
          <p class="font-medium">Streamable HTTP endpoint</p>
          <div class="mt-2 mb-5 flex items-center gap-3 rounded-lg bg-gray-100 px-4 py-3 dark:bg-gray-800">
            <code class="flex-1 break-all">{{ endpoint }}</code>
            <app-button size="sm" variant="secondary" (onClick)="copy(endpoint)">Copy</app-button>
          </div>
          <ng-container *ngTemplateOutlet="config" />
        </div>
      </app-card>

      <ng-template #config let-token>
        <div class="flex flex-wrap items-center gap-2">
          @for (client of clients; track client.label) {
            <button type="button" class="rounded-lg px-3 py-2 font-medium transition-colors hover:bg-gray-100 aria-pressed:bg-primary-600 aria-pressed:text-white aria-pressed:hover:bg-primary-700 dark:hover:bg-gray-800"
              [attr.aria-pressed]="client === selected()" (click)="selected.set(client)">{{ client.label }}</button>
          }
          <app-button class="ml-auto" size="sm" variant="secondary"
            (onClick)="copy(selected().build(endpoint, token))">Copy snippet</app-button>
        </div>
        <pre class="my-3 whitespace-pre-wrap break-all rounded-lg bg-gray-950 p-4 text-xs leading-5 text-gray-100"><code>{{ selected().build(endpoint, token) }}</code></pre>
        <p class="text-gray-600 dark:text-gray-400">
          @if (!token) { Replace <code>&lt;token&gt;</code> with your agent token. }
          @if (selected().build === clients[2].build) { Run the bridge from the StewardSync repository with Bun installed. }
          @if (token) { This snippet contains your secret. Keep it out of logs and shell history. }
        </p>
      </ng-template>

      <app-card [noPadding]="true">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-6 py-4 dark:border-gray-700">
          <h2 class="text-lg font-semibold">Agent Tokens</h2>
          @if (auth.userRole() === "league_manager" && verified()) {
            <label class="flex cursor-pointer items-center gap-2">
              <input type="checkbox" [ngModel]="includeAllForAdmin()" (ngModelChange)="includeAllForAdmin.set($event)" />
              Show all league tokens
            </label>
          }
        </div>
        @if (list(); as query) {
          @if (query.loading()) {
            <div class="py-10">
              <app-loading text="Loading agent tokens..." />
            </div>
          } @else if (!query.error()) {
            @if (query.data()?.length) {
              <div class="overflow-x-auto">
                <table class="block w-full text-left lg:table">
                  <thead class="hidden bg-gray-50 text-gray-600 dark:bg-gray-800 dark:text-gray-300 lg:table-header-group">
                    <tr>
                      <th class="px-4 py-3 first:pl-6">Name / Token Prefix</th><th class="px-4 py-3">Role Ceiling</th>
                      <th class="px-4 py-3">Read Scopes</th>
                      @if (showOwner()) { <th class="px-4 py-3">Owner</th> }
                      <th class="px-4 py-3">Last Used</th><th class="px-4 py-3">Expires</th><th class="px-4 py-3">Status</th>
                      <th class="px-4 py-3 last:pr-6"><span class="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody class="block divide-y divide-gray-200 dark:divide-gray-700 lg:table-row-group">
                    @for (item of query.data(); track item._id) {
                      <tr class="grid grid-cols-2 items-center gap-4 px-6 py-5 lg:table-row lg:[&>td]:px-4 lg:[&>td]:py-4 lg:[&>td:first-child]:pl-6 lg:[&>td:last-child]:pr-6">
                        <td class="col-span-2">
                          <div class="break-words font-semibold">{{ item.name }}</div>
                          <code class="text-xs text-gray-600 dark:text-gray-400">{{ item.tokenPrefix }}…</code>
                        </td>
                        <td><span class="block lg:hidden">Role Ceiling</span>
                          <app-badge variant="primary">{{ roleLabel(item.roleScope) }}</app-badge>
                        </td>
                        <td class="col-span-2">
                          <span class="block lg:hidden">Read Scopes</span>
                          <div class="flex flex-wrap gap-1.5 lg:min-w-48">
                            @for (scope of item.scopes; track scope) { <app-badge size="sm">{{ scope }}</app-badge> }
                          </div>
                        </td>
                        @if (showOwner()) {
                          <td class="break-words"><span class="block lg:hidden">Owner</span>{{ item.createdByName }}</td>
                        }
                        <td><span class="block lg:hidden">Last Used</span>{{ (item.lastUsedAt | dateFormat) || 'Never' }}</td>
                        <td><span class="block lg:hidden">Expires</span>{{ (item.expiresAt | dateFormat) || 'Never' }}</td>
                        <td><app-badge [variant]="statusColors[item.status]">{{ item.status | titlecase }}</app-badge></td>
                        <td class="text-right">
                          @if (item.status === 'active') {
                            <app-button size="sm" variant="danger" (onClick)="revoking.set(item)">Revoke</app-button>
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            } @else {
              <p class="px-6 py-8 text-gray-600 dark:text-gray-400">No tokens yet. Create a separate token for each agent.</p>
            }
          }
        }
      </app-card>

      @if (auth.userRole() === "league_manager" && activeSession(); as sessionToken) {
        <app-agent-access-controls [sessionToken]="sessionToken" />
      }

      <app-card title="Phase 1 Read-Only Capabilities" subtitle="The token’s role ceiling and read scopes limit which tools it can use.">
        <dl class="grid gap-4 py-1 sm:grid-cols-2 xl:grid-cols-4">
          @for (entry of capabilities; track entry[0]) {
            <div class="rounded-lg border border-gray-200 bg-gray-50/70 p-4 dark:border-gray-700 dark:bg-gray-800/50">
              <dt class="font-semibold text-gray-900 dark:text-gray-100">{{ entry[0] }}</dt>
              <dd class="mt-1.5 text-gray-600 dark:text-gray-400">{{ entry[1] }}</dd>
            </div>
          }
        </dl>
      </app-card>

      <app-modal title="Create Agent Token" size="xl" [isOpen]="creating()" [showClose]="!busy()"
        [closeOnBackdrop]="false" (close)="creating.set(false)">
        <fieldset [disabled]="busy()" class="grid gap-4 sm:grid-cols-2">
          <label class="sm:col-span-2">Token Name
            <input class="input mt-1" required maxlength="80" placeholder="Claude Steward Assistant"
              [ngModel]="name()" (ngModelChange)="name.set($event)" />
          </label>
          <label>Role Ceiling
            <select class="input mt-1" [ngModel]="role()" (ngModelChange)="changeRole($event)">
              @for (choice of roles(); track choice) { <option [value]="choice">{{ roleLabel(choice) }}</option> }
            </select>
          </label>
          <label>Expiration
            <select class="input mt-1" [ngModel]="days()" (ngModelChange)="days.set($event)">
              @for (duration of [30, 90, 365]; track duration) { <option [ngValue]="duration">{{ duration }} days</option> }
            </select>
          </label>
          <div class="flex flex-wrap items-center justify-between sm:col-span-2">
            <h4 class="font-semibold">Read-Only Scopes</h4>
            <app-button variant="secondary" size="sm" (onClick)="scopes.set(allowed())">Select all allowed</app-button>
          </div>
          @for (def of definitions; track def.scope) {
            <label class="flex items-start gap-3 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
              <input type="checkbox" class="mt-1" [disabled]="!allowed().includes(def.scope)"
                [checked]="scopes().includes(def.scope)" (change)="toggleScope(def.scope)" />
              <span class="min-w-0 flex-1">
                <span class="flex flex-wrap items-center gap-2">
                  <strong>{{ def.label }}</strong>
                  <code class="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-300">{{ def.scope }}</code>
                </span>
                <span class="mt-0.5 block text-gray-600 dark:text-gray-400">{{ def.description }}</span>
                @if (!allowed().includes(def.scope)) {
                  <span class="text-amber-800 dark:text-amber-300">Requires {{ roleLabel(def.minRole) }} or higher</span>
                }
              </span>
            </label>
          }
        </fieldset>
        <div class="mt-6 flex justify-end gap-2">
          <app-button variant="ghost" [disabled]="busy()" (onClick)="creating.set(false)">Cancel</app-button>
          <app-button [loading]="busy()" [disabled]="!name().trim() || !scopes().length" (onClick)="create()">Create Agent Token</app-button>
        </div>
      </app-modal>

      @if (secret(); as token) {
        <app-modal title="Agent Token Created" size="lg" [isOpen]="true" [closeOnBackdrop]="false" (close)="secret.set(null)">
          <p role="alert" class="rounded-lg bg-amber-50 p-4 font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200">
            Copy this token now — it will not be shown again.
          </p>
          <div class="my-5 flex flex-wrap items-center gap-3">
            <code class="flex-1 break-all rounded-lg bg-gray-100 p-3 dark:bg-gray-800">{{ token }}</code>
            <app-button (onClick)="copy(token)">Copy Token</app-button>
          </div>
          <ng-container *ngTemplateOutlet="config; context: { $implicit: token }" />
          <div class="mt-5 text-right"><app-button variant="secondary" (onClick)="secret.set(null)">Done</app-button></div>
        </app-modal>
      }

      @if (revoking(); as item) {
        <app-modal title="Revoke Agent Token?" [isOpen]="true" [showClose]="!busy()" [closeOnBackdrop]="false" (close)="revoking.set(null)">
          <p class="break-words">Revoking <strong>{{ item.name }}</strong> ({{ item.tokenPrefix }}…) immediately disconnects any agent using it. This cannot be undone.</p>
          <div class="mt-6 flex justify-end gap-2">
            <app-button variant="ghost" [disabled]="busy()" (onClick)="revoking.set(null)">Cancel</app-button>
            <app-button variant="danger" [loading]="busy()" (onClick)="revoke(item)">Revoke Token</app-button>
          </div>
        </app-modal>
      }
    </div>
  `,
})
export class AgentConnectionsComponent {
  readonly auth = inject(AuthService);
  private readonly convex = inject(ConvexService);
  private readonly toast = inject(ToastService);

  readonly endpoint = deriveMcpEndpointUrl(appRuntimeConfig.convexUrl);
  readonly clients = [
    { label: "Streamable HTTP JSON", build: buildStreamableHttpConfigSnippet },
    { label: "Claude Code CLI", build: buildClaudeCodeCommand },
    { label: "Stdio Bridge", build: buildStdioBridgeConfigSnippet },
  ];
  readonly selected = signal(this.clients[0]);
  readonly capabilities = [
    ["Series & Events", "Browse series, schedules and races."],
    ["Drivers & Profiles", "Look up drivers and classifications."],
    ["Reports & Queue", "Search incidents and summarize the review queue."],
    ["Reviews", "Read steward assessments and recommended penalties."],
    ["Statistics & Rundowns", "Summarize incidents and review activity by event."],
    ["Race Ban Reviews", "Check race ban reviews visible to your role."],
    ["Stewards", "Find stewards and their roles."],
  ];
  readonly statusColors = { active: "success", expired: "warning", revoked: "danger" } as const;
  readonly verified = signal(false);
  readonly activeSession = signal<string | null>(null);
  readonly includeAllForAdmin = signal(false);
  readonly showOwner = computed(() => this.auth.userRole() === "league_manager" && this.includeAllForAdmin());
  readonly list = signal<ReturnType<AgentConnectionsComponent["subscribe"]> | null>(null);
  readonly creating = signal(false);
  readonly revoking = signal<AgentToken | null>(null);
  readonly secret = signal<string | null>(null);
  readonly busy = signal(false);
  readonly name = signal("");
  readonly days = signal<number>(90);
  readonly role = signal<AgentRole>("driver");
  readonly roles = computed(() => AGENT_ROLES.filter(role => isRoleAtLeast(this.auth.userRole() ?? "driver", role)));
  readonly definitions = AGENT_SCOPE_DEFINITIONS;
  readonly scopes = signal<AgentReadScope[]>([]);
  readonly allowed = computed(() => this.definitions.filter(def => isRoleAtLeast(this.role(), def.minRole)).map(def => def.scope));
  readonly queryHasActiveTokens = computed(() => !!this.list()?.data()?.some(item => item.status === "active"));

  constructor() {
    effect(() => {
      this.auth.getUserId();
      this.secret.set(null);
      this.creating.set(false);
      this.revoking.set(null);
      this.includeAllForAdmin.set(false);
    }, { allowSignalWrites: true });

    effect(onCleanup => {
      this.auth.sessionVersion();
      const sessionToken = this.session();
      this.activeSession.set(sessionToken);
      const query = sessionToken ? this.subscribe(sessionToken, this.showOwner()) : null;
      this.list.set(query);
      onCleanup(() => query?.unsubscribe());
    }, { allowSignalWrites: true });
  }

  roleLabel(role: string): string {
    return role.split("_").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  }

  openCreate(): void {
    this.name.set("");
    this.days.set(90);
    this.role.set(this.auth.userRole() ?? "driver");
    this.scopes.set([]);
    this.creating.set(true);
  }

  changeRole(role: AgentRole): void {
    this.role.set(role);
    this.scopes.update(scopes => scopes.filter(scope => this.allowed().includes(scope)));
  }

  toggleScope(scope: AgentReadScope): void {
    if (!this.allowed().includes(scope)) return;
    this.scopes.update(scopes => scopes.includes(scope) ? scopes.filter(s => s !== scope) : [...scopes, scope]);
  }

  async create(): Promise<void> {
    const ownerId = this.auth.getUserId();
    const sessionToken = this.session();
    if (!sessionToken || this.busy()) return;
    this.busy.set(true);
    try {
      const result = await this.convex.action(api.agentTokens.create, {
        sessionToken, name: this.name().trim(), roleScope: this.role(),
        scopes: this.scopes(), expiresInDays: this.days(),
      });
      this.creating.set(false);
      if (ownerId === this.auth.getUserId()) this.secret.set(result.token);
    } catch {
      this.toast.error("Could not create the token. Check your session and selected scopes.");
    } finally {
      this.busy.set(false);
    }
  }

  async revoke(item: AgentToken): Promise<void> {
    const sessionToken = this.session();
    if (!sessionToken || this.busy()) return;
    this.busy.set(true);
    try {
      await this.convex.action(api.agentTokens.revoke, { sessionToken, tokenId: item._id });
      this.revoking.set(null);
      this.toast.success("Agent token revoked.");
    } catch {
      this.toast.error("Could not revoke the token. Check your session and try again.");
    } finally {
      this.busy.set(false);
    }
  }

  async revokeAll(): Promise<void> {
    const sessionToken = this.session();
    if (!sessionToken || this.busy()) return;
    if (!window.confirm("Revoke every MCP token owned by your account? This cannot be undone.")) return;
    this.busy.set(true);
    try {
      await this.convex.action(api.agentTokens.revokeAll, { sessionToken });
      this.toast.success("All of your MCP tokens were revoked.");
    } catch {
      this.toast.error("Could not revoke your MCP tokens. Check your session and try again.");
    } finally {
      this.busy.set(false);
    }
  }

  async copy(value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.toast.success("Copied to clipboard.");
    } catch {
      this.toast.error("Clipboard unavailable. Select and copy the text manually.");
    }
  }

  private subscribe(sessionToken: string, includeAllForAdmin: boolean) {
    return this.convex.createReactiveQuery(api.agentTokens.list, { sessionToken, includeAllForAdmin });
  }

  private session(): string | null {
    try {
      const token = this.auth.requireSessionToken();
      this.verified.set(true);
      return token;
    } catch {
      this.verified.set(false);
      this.creating.set(false);
      this.revoking.set(null);
      return null;
    }
  }
}
