import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AdminDataService } from '../admin-data.service';
import { AppItem, AppListing, AppThread, appItemKind, appStatusLabel } from '../models';

type Filter = 'waiting' | 'open' | 'all';

/**
 * InfiniTrack's and InfiniHerd's own support, read and answered live through
 * /api/support-bridge. A reply here is sent by the app, exactly as if it had
 * been written in the app's Support Inbox or on the feedback thread, so the
 * conversation is the same in both places.
 */
@Component({
  selector: 'app-admin-app-support',
  standalone: true,
  imports: [DatePipe, FormsModule],
  templateUrl: './app-support.component.html',
  styleUrl: './app-support.component.scss',
})
export class AppSupportComponent {
  private readonly data = inject(AdminDataService);

  readonly listings = input.required<AppListing[]>();
  readonly items = input.required<AppItem[]>();
  readonly loading = input(false);
  readonly includeClosed = input(false);
  /** Ask the parent to fetch again (after a change, or to include closed items). */
  readonly reload = output<{ includeClosed: boolean }>();

  readonly filter = signal<Filter>('waiting');
  readonly openKey = signal<string | null>(null);
  readonly thread = signal<AppThread | null>(null);
  readonly threadLoading = signal(false);
  readonly draft = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');

  readonly kind = appItemKind;
  readonly statusLabel = appStatusLabel;

  readonly problems = computed(() => this.listings().filter((l) => l.error));
  readonly unconfigured = computed(() => this.listings().filter((l) => !l.configured));

  readonly visible = computed(() => {
    const f = this.filter();
    return this.items().filter((i) => (f === 'waiting' ? i.waitingOnUs : f === 'open' ? i.open : true));
  });

  count(f: Filter): number {
    return this.items().filter((i) => (f === 'waiting' ? i.waitingOnUs : f === 'open' ? i.open : true)).length;
  }

  setFilter(f: Filter) {
    this.filter.set(f);
    if (f === 'all' && !this.includeClosed()) this.reload.emit({ includeClosed: true });
  }

  key(i: AppItem): string {
    return `${i.app}:${i.source}:${i.id}`;
  }

  appName(i: AppItem): string {
    return this.listings().find((l) => l.app === i.app)?.name ?? i.app;
  }

  async toggle(i: AppItem) {
    if (this.openKey() === this.key(i)) {
      this.openKey.set(null);
      this.thread.set(null);
      return;
    }
    this.openKey.set(this.key(i));
    this.thread.set(null);
    this.draft.set('');
    this.notice.set('');
    await this.loadThread(i);
  }

  private async loadThread(i: AppItem) {
    this.threadLoading.set(true);
    this.error.set('');
    try {
      const t = await this.data.appThread(i.app, i.source, i.id);
      if (this.openKey() === this.key(i)) this.thread.set(t);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load the conversation.');
    } finally {
      this.threadLoading.set(false);
    }
  }

  async send(i: AppItem) {
    const body = this.draft().trim();
    if (!body) return;
    await this.run(async () => {
      await this.data.appReply(i.app, i.source, i.id, body);
      this.draft.set('');
      this.notice.set(i.source === 'inbox' ? `Emailed to ${i.contactEmail} from ${this.appName(i)}.` : `Posted on the thread in ${this.appName(i)}.`);
      await this.loadThread(i);
      this.reload.emit({ includeClosed: this.includeClosed() });
    });
  }

  async setStatus(i: AppItem, status: string) {
    await this.run(async () => {
      await this.data.appStatus(i.app, i.source, i.id, status);
      this.notice.set(`Marked ${this.statusLabel(status).toLowerCase()} in ${this.appName(i)}.`);
      this.reload.emit({ includeClosed: this.includeClosed() });
    });
  }

  private async run(work: () => Promise<void>) {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await work();
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      this.busy.set(false);
    }
  }
}
