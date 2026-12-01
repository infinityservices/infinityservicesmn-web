import { DatePipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { SUPPORT_PRODUCTS, SupportProduct, productLabel } from '../../shared/support-products';
import { AdminDataService } from '../admin-data.service';
import { AppSupportComponent } from './app-support.component';
import {
  AppListing,
  SupportArticle,
  SupportTicket,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TicketPriority,
  TicketStatus,
  isOpenTicket,
  labelFor,
  mergeAppItems,
  ticketReplyLink,
} from '../models';

type Tab = 'apps' | 'tickets' | 'notes';
type StatusFilter = TicketStatus | 'open' | 'all';
type ProductFilter = SupportProduct | 'all';

const VERCEL_TEAM = 'infinity-services';

@Component({
  selector: 'app-admin-support',
  standalone: true,
  imports: [AppSupportComponent, DatePipe, FormsModule, RouterLink],
  templateUrl: './support.component.html',
  styleUrl: './support.component.scss',
})
export class SupportComponent implements OnInit {
  private readonly data = inject(AdminDataService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly tab = signal<Tab>('apps');

  // Live from InfiniTrack and InfiniHerd (nothing stored here).
  readonly appListings = signal<AppListing[]>([]);
  readonly appItems = computed(() => mergeAppItems(this.appListings()));
  readonly appsLoading = signal(true);
  readonly appsIncludeClosed = signal(false);
  readonly appsWaiting = computed(() => this.appItems().filter((i) => i.waitingOnUs).length);
  /** The product cards filter this tab too; a non-app product shows nothing here. */
  readonly visibleAppItems = computed(() => {
    const p = this.productFilter();
    return p === 'all' ? this.appItems() : this.appItems().filter((i) => i.app === p);
  });
  readonly tickets = signal<SupportTicket[]>([]);
  readonly articles = signal<SupportArticle[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly busyId = signal<string | null>(null);

  readonly products = SUPPORT_PRODUCTS;
  readonly statuses = TICKET_STATUSES;
  readonly priorities = TICKET_PRIORITIES;
  readonly productLabel = productLabel;
  readonly replyLink = ticketReplyLink;

  // Tickets
  readonly statusFilter = signal<StatusFilter>('open');
  readonly productFilter = signal<ProductFilter>('all');
  readonly openId = signal<string | null>(null);
  readonly notesDraft = signal('');

  readonly statusFilters: { value: StatusFilter; label: string }[] = [
    { value: 'open', label: 'Open' },
    { value: 'new', label: 'New' },
    { value: 'in_progress', label: 'In progress' },
    { value: 'waiting', label: 'Waiting' },
    { value: 'resolved', label: 'Resolved' },
    { value: 'all', label: 'All' },
  ];

  readonly visibleTickets = computed(() => {
    const p = this.productFilter();
    return this.tickets()
      .filter((t) => this.matchesStatus(t, this.statusFilter()))
      .filter((t) => p === 'all' || t.product === p);
  });

  /** Open items per product, for the product cards: tickets here plus what is open in each app. */
  readonly openByProduct = computed(() => {
    const counts: Partial<Record<string, number>> = {};
    for (const t of this.tickets()) {
      if (isOpenTicket(t)) counts[t.product] = (counts[t.product] ?? 0) + 1;
    }
    for (const i of this.appItems()) {
      if (i.open) counts[i.app] = (counts[i.app] ?? 0) + 1;
    }
    return counts;
  });

  // Troubleshooting notes
  readonly articleProduct = signal<ProductFilter>('all');
  readonly search = signal('');
  readonly editing = signal<Partial<SupportArticle> | null>(null);

  readonly visibleArticles = computed(() => {
    const p = this.articleProduct();
    const q = this.search().trim().toLowerCase();
    return this.articles()
      .filter((a) => p === 'all' || a.product === p)
      .filter((a) => !q || a.title.toLowerCase().includes(q) || a.body.toLowerCase().includes(q));
  });

  async ngOnInit() {
    const params = this.route.snapshot.queryParamMap;
    const tab = params.get('tab');
    if (tab === 'notes' || tab === 'tickets') this.tab.set(tab);
    void this.loadApps();
    await this.load();
    const open = params.get('open');
    const ticket = open && this.tickets().find((t) => t.id === open);
    if (ticket) {
      this.tab.set('tickets');
      this.statusFilter.set('all');
      this.toggle(ticket);
    }
  }

  async load() {
    try {
      const [tickets, articles] = await Promise.all([this.data.tickets(), this.data.articles()]);
      this.tickets.set(tickets);
      this.articles.set(articles);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load support data.');
    } finally {
      this.loading.set(false);
    }
  }

  /** The apps answer on their own time; a slow or down app never holds up the tickets here. */
  async loadApps(includeClosed = this.appsIncludeClosed()) {
    this.appsIncludeClosed.set(includeClosed);
    this.appsLoading.set(true);
    try {
      this.appListings.set(await this.data.appSupport(!includeClosed));
    } catch (err) {
      this.appListings.set([]);
      this.error.set(err instanceof Error ? err.message : 'Could not load support from the apps.');
    } finally {
      this.appsLoading.set(false);
    }
  }

  setTab(tab: Tab) {
    this.tab.set(tab);
    this.router.navigate([], { queryParams: { tab: tab === 'apps' ? null : tab }, replaceUrl: true });
  }

  matchesStatus(t: SupportTicket, f: StatusFilter): boolean {
    if (f === 'all') return true;
    if (f === 'open') return isOpenTicket(t);
    if (f === 'resolved') return t.status === 'resolved' || t.status === 'closed';
    return t.status === f;
  }

  count(f: StatusFilter): number {
    const p = this.productFilter();
    return this.tickets().filter((t) => this.matchesStatus(t, f) && (p === 'all' || t.product === p)).length;
  }

  statusLabel(s: TicketStatus) {
    return labelFor(this.statuses, s);
  }

  statusClass(s: TicketStatus) {
    return { new: 'blue', in_progress: 'amber', waiting: '', resolved: 'green', closed: 'green' }[s];
  }

  priorityClass(p: TicketPriority) {
    return { low: '', normal: '', high: 'amber', urgent: 'red' }[p];
  }

  vercelUrl(project: string) {
    return `https://vercel.com/${VERCEL_TEAM}/${project}`;
  }

  toggle(t: SupportTicket) {
    if (this.openId() === t.id) {
      this.openId.set(null);
    } else {
      this.openId.set(t.id);
      this.notesDraft.set(t.notes ?? '');
    }
  }

  private patchLocal(id: string, patch: Partial<SupportTicket>) {
    this.tickets.update((list) => list.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }

  async setStatus(t: SupportTicket, status: TicketStatus) {
    await this.run(t.id, async () => {
      await this.data.updateTicket(t.id, { status });
      this.patchLocal(t.id, { status });
    });
  }

  async setPriority(t: SupportTicket, priority: TicketPriority) {
    await this.run(t.id, async () => {
      await this.data.updateTicket(t.id, { priority });
      this.patchLocal(t.id, { priority });
    });
  }

  async saveNotes(t: SupportTicket) {
    const notes = this.notesDraft().trim() || null;
    await this.run(t.id, async () => {
      await this.data.updateTicket(t.id, { notes });
      this.patchLocal(t.id, { notes });
    });
  }

  /** Starts a troubleshooting note from a ticket, so a fix can be reused next time. */
  noteFromTicket(t: SupportTicket) {
    this.editing.set({
      product: t.product,
      title: t.subject,
      body: `Symptom:\n${t.message}\n\nFix:\n${this.notesDraft().trim()}`,
      pinned: false,
    });
    this.setTab('notes');
  }

  // Notes
  newArticle() {
    const p = this.articleProduct();
    this.editing.set({ product: p === 'all' ? 'infinitrack' : p, title: '', body: '', pinned: false });
  }

  editArticle(a: SupportArticle) {
    this.editing.set({ ...a });
  }

  patchEditing(patch: Partial<SupportArticle>) {
    this.editing.update((e) => (e ? { ...e, ...patch } : e));
  }

  async saveArticle() {
    const e = this.editing();
    if (!e || !e.title?.trim() || !e.product) return;
    await this.run('article', async () => {
      await this.data.saveArticle({
        ...e,
        product: e.product!,
        title: e.title!.trim(),
        body: e.body ?? '',
      });
      this.articles.set(await this.data.articles());
      this.editing.set(null);
    });
  }

  async deleteArticle(a: SupportArticle) {
    if (!confirm(`Delete "${a.title}"?`)) return;
    await this.run('article', async () => {
      await this.data.deleteArticle(a.id);
      this.articles.update((list) => list.filter((x) => x.id !== a.id));
      this.editing.set(null);
    });
  }

  private async run(id: string, work: () => Promise<void>) {
    this.busyId.set(id);
    this.error.set('');
    try {
      await work();
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      this.busyId.set(null);
    }
  }
}
