import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { AdminDataService } from '../admin-data.service';
import { AnalyticsRow, AnalyticsSummary, conversionRate, lastDays, percentChange } from '../models';
import { IGNORE_KEY } from '../../shared/analytics';

const COUNTRY_NAMES = typeof Intl !== 'undefined' && 'DisplayNames' in Intl
  ? new Intl.DisplayNames(['en'], { type: 'region' })
  : null;

interface Bar {
  day: string;
  visitors: number;
  views: number;
  x: number;
  y: number;
  h: number;
}

@Component({
  selector: 'app-admin-analytics',
  standalone: true,
  imports: [DatePipe, NgTemplateOutlet],
  templateUrl: './analytics.component.html',
  styleUrl: './analytics.component.scss',
})
export class AnalyticsComponent implements OnInit {
  private readonly data = inject(AdminDataService);

  readonly ranges = [
    { days: 7, label: '7 days' },
    { days: 30, label: '30 days' },
    { days: 90, label: '90 days' },
  ];
  readonly days = signal(30);
  readonly summary = signal<AnalyticsSummary | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly hover = signal<Bar | null>(null);
  readonly ignored = signal(readIgnored());

  readonly vercelAnalyticsUrl = 'https://vercel.com/infinity-services/infinityservicesmn-web/analytics';

  readonly kpis = computed(() => {
    const s = this.summary();
    if (!s) return [];
    const perVisitor = s.visitors ? Math.round((s.views / s.visitors) * 10) / 10 : 0;
    return [
      { label: 'Visitors', value: s.visitors.toLocaleString(), change: percentChange(s.visitors, s.prev_visitors) },
      { label: 'Page views', value: s.views.toLocaleString(), change: percentChange(s.views, s.prev_views) },
      { label: 'Pages per visitor', value: String(perVisitor), change: null },
      {
        label: 'Leads',
        value: s.leads.toLocaleString(),
        change: percentChange(s.leads, s.prev_leads),
        sub: `${conversionRate(s.leads, s.visitors)}% of visitors`,
      },
    ];
  });

  // Chart geometry (SVG user units; the SVG scales to the card width).
  readonly chartW = 720;
  readonly chartH = 180;
  readonly padTop = 12;
  readonly padBottom = 22;

  readonly maxVisitors = computed(() => niceMax(Math.max(0, ...(this.summary()?.daily ?? []).map((d) => d.visitors))));

  readonly bars = computed<Bar[]>(() => {
    const daily = this.summary()?.daily ?? [];
    if (!daily.length) return [];
    const plotH = this.chartH - this.padTop - this.padBottom;
    const slot = this.chartW / daily.length;
    const max = this.maxVisitors();
    return daily.map((d, i) => {
      const h = max ? (d.visitors / max) * plotH : 0;
      return { ...d, x: i * slot, y: this.padTop + plotH - h, h };
    });
  });

  readonly barWidth = computed(() => {
    const n = this.bars().length || 1;
    return Math.max(2, this.chartW / n - 2); // 2-unit gap between bars
  });

  /** A few date labels along the bottom so they never collide. */
  readonly xLabels = computed(() => {
    const bars = this.bars();
    const step = Math.ceil(bars.length / 6);
    return bars.filter((_, i) => i % step === 0);
  });

  readonly gridLines = computed(() => {
    const max = this.maxVisitors();
    const plotH = this.chartH - this.padTop - this.padBottom;
    return [0, 0.5, 1].map((f) => ({ value: Math.round(max * f), y: this.padTop + plotH - plotH * f }));
  });

  async ngOnInit() {
    await this.load();
  }

  async setRange(days: number) {
    this.days.set(days);
    await this.load();
  }

  async load() {
    this.loading.set(true);
    this.error.set('');
    try {
      const { from, to } = lastDays(this.days());
      this.summary.set(await this.data.analyticsSummary(from, to));
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load analytics.');
    } finally {
      this.loading.set(false);
    }
  }

  share(row: AnalyticsRow, rows: AnalyticsRow[], key: 'views' | 'visitors' = 'views'): number {
    const max = Math.max(...rows.map((r) => r[key]));
    return max ? (row[key] / max) * 100 : 0;
  }

  countryName(code: string): string {
    if (code === '??') return 'Unknown';
    try {
      return COUNTRY_NAMES?.of(code) ?? code;
    } catch {
      return code;
    }
  }

  toggleIgnore() {
    const next = !this.ignored();
    try {
      localStorage.setItem(IGNORE_KEY, next ? '1' : '0');
    } catch {
      /* storage blocked */
    }
    this.ignored.set(next);
  }
}

function readIgnored(): boolean {
  try {
    return localStorage.getItem(IGNORE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Rounds an axis maximum up to 1, 2, 5 × 10ⁿ so gridlines land on round numbers. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(value));
  const n = value / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return nice * pow;
}
