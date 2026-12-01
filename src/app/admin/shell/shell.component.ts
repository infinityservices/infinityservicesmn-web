import {
  Component,
  DestroyRef,
  HostListener,
  OnDestroy,
  OnInit,
  ViewEncapsulation,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Meta } from '@angular/platform-browser';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { AdminThemeService } from '../admin-theme';
import { supabase } from '../supabase';
import { AdminIconComponent, AdminIconName } from './admin-icon';

export interface AdminNavItem {
  path: string;
  label: string;
  icon: AdminIconName;
  exact: boolean;
}

export interface AdminNavBand {
  /** Shown above the band, uppercase, like the bands in InfiniTrack's sidebar. */
  label: string;
  items: AdminNavItem[];
}

/** The sidebar, in bands. Same order and grouping on every screen size. */
export const ADMIN_NAV: AdminNavBand[] = [
  {
    label: 'Overview',
    items: [{ path: '/admin', label: 'Dashboard', icon: 'dashboard', exact: true }],
  },
  {
    label: 'Business',
    items: [
      { path: '/admin/leads', label: 'Leads', icon: 'leads', exact: false },
      { path: '/admin/clients', label: 'Clients', icon: 'clients', exact: false },
      { path: '/admin/projects', label: 'Projects', icon: 'projects', exact: false },
      { path: '/admin/billing', label: 'Billing', icon: 'billing', exact: false },
    ],
  },
  {
    label: 'Insight',
    items: [
      { path: '/admin/analytics', label: 'Analytics', icon: 'analytics', exact: false },
      { path: '/admin/support', label: 'Support', icon: 'support', exact: false },
    ],
  },
];

const COLLAPSE_KEY = 'is-admin-sidebar';
/** Below this the sidebar becomes an overlay opened from the header, as in the apps. */
const HANDSET_QUERY = '(max-width: 860px)';

@Component({
  selector: 'app-admin-shell',
  standalone: true,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, AdminIconComponent],
  templateUrl: './shell.component.html',
  // Shared admin styles (tables, cards, forms) live here and apply to every admin page.
  styleUrls: ['./shell.component.scss', './admin-pages.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class ShellComponent implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly meta = inject(Meta);
  readonly theme = inject(AdminThemeService);
  readonly bands = ADMIN_NAV;

  readonly email = signal('');
  /** The desktop rail: 260px with labels, or 72px with icons only. Remembered per browser. */
  readonly collapsed = signal(readCollapsed());
  /** The handset overlay. */
  readonly sidebarOpen = signal(false);
  readonly userMenuOpen = signal(false);
  readonly handset = signal(false);

  readonly initials = computed(() => initialsOf(this.email()));
  /** Collapse applies only to the desktop rail; on a phone the overlay always shows labels. */
  readonly railCollapsed = computed(() => this.collapsed() && !this.handset());

  private media: MediaQueryList | null = null;
  private readonly onMedia = (e: MediaQueryListEvent) => {
    this.handset.set(e.matches);
    if (!e.matches) this.sidebarOpen.set(false);
  };

  constructor() {
    this.router.events
      .pipe(
        filter((e) => e instanceof NavigationEnd),
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe(() => {
        this.sidebarOpen.set(false);
        this.userMenuOpen.set(false);
      });
  }

  async ngOnInit() {
    this.theme.attach();
    // Keep Jeremy's own visits out of the site analytics on this browser
    // (unless he has turned that off on the Analytics page).
    try {
      if (localStorage.getItem('is-analytics-ignore') === null) {
        localStorage.setItem('is-analytics-ignore', '1');
      }
    } catch {
      /* storage blocked */
    }
    this.meta.updateTag({ name: 'robots', content: 'noindex, nofollow' });

    if (typeof window !== 'undefined' && window.matchMedia) {
      this.media = window.matchMedia(HANDSET_QUERY);
      this.handset.set(this.media.matches);
      this.media.addEventListener('change', this.onMedia);
    }

    const { data } = await supabase().auth.getUser();
    this.email.set(data.user?.email ?? '');
  }

  ngOnDestroy() {
    this.meta.removeTag('name="robots"');
    this.media?.removeEventListener('change', this.onMedia);
  }

  toggleCollapsed() {
    this.collapsed.set(!this.collapsed());
    try {
      localStorage.setItem(COLLAPSE_KEY, this.collapsed() ? 'collapsed' : 'open');
    } catch {
      /* storage blocked: the choice lasts until reload */
    }
  }

  toggleUserMenu(event: Event) {
    event.stopPropagation();
    this.userMenuOpen.set(!this.userMenuOpen());
  }

  @HostListener('document:click')
  closeMenus() {
    this.userMenuOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  onEscape() {
    this.userMenuOpen.set(false);
    this.sidebarOpen.set(false);
  }

  async signOut() {
    this.userMenuOpen.set(false);
    await supabase().auth.signOut();
    await this.router.navigate(['/admin/login']);
  }
}

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

/** "jeremy@infinityservicesmn.com" -> "J"; "ann.peters@x.com" -> "AP". */
export function initialsOf(email: string): string {
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._\-+]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : local.slice(0, 1);
  return letters.toUpperCase() || '?';
}
